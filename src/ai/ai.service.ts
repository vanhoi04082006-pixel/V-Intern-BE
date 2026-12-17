import { Inject, Injectable, Logger, Optional,ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AiRun } from './entities/ai-run.entity';
import {
  AiProvider,
  AiTokenUsage,
  AI_PROVIDER_TOKEN,
} from './ai-provider.interface';
import { AiInvalidResponseError, AiProviderUnavailableError, AiRunInterruptedError, aiErrorCode } from './ai-errors';
import { withBoundedRetries } from './ai-retry';
import { AiRuntimeService } from './ai-runtime.service';
import { GeminiProvider } from './providers/gemini.provider';
import type { AiInvocation, AiOutcome } from './ai-invocation';
import { businessAgent } from '../agents/definitions/business-agents';
import { BusinessAgentEngine } from '../agents/runtime/business-agent-engine';
import { ShopAiKeyRouter } from './shopaikey-router';
import { AiExecutionService } from './execution/ai-execution.service';
import { ExecutionStrategyPolicy } from './execution/execution-strategy';
import { OllamaProvider } from './providers/ollama.provider';

/**
 * AI CORE facade (Phase 4, spec 21/33/39) — the ONLY entry point domain
 * services use. Responsibilities:
 * 1. Resolve the configured provider (NULL token = honest
 *    AI_PROVIDER_UNAVAILABLE — production NEVER falls back to fake scores,
 *    spec 25).
 * 2. Persist an ai_runs provenance row BEFORE the call (running) and update
 *    it after (succeeded/failed + latency/tokens/errorCode — spec 33/70).
 * 3. Apply bounded retries for transient failures only (spec 28).
 *
 * Timeout lives INSIDE each provider attempt (AbortController — spec 27);
 * this service deliberately does not double-wrap.
 */
@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);

  constructor(
    @InjectRepository(AiRun) private readonly runs: Repository<AiRun>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    // Provider may legitimately be NULL (AI unconfigured) — optional token.
    @Inject(AI_PROVIDER_TOKEN) private readonly provider: AiProvider | ShopAiKeyRouter | null,
    private readonly runtime: AiRuntimeService,
    private readonly business: BusinessAgentEngine,
    @Optional() private readonly executions?: AiExecutionService,
    @Optional() private readonly strategies?: ExecutionStrategyPolicy,
  ) {}

  get isConfigured(): boolean {
    return this.provider !== null;
  }

  get providerName(): string | null {
    return this.provider?.name ?? null;
  }

  get modelName(): string | null {
    return this.provider?.model ?? null;
  }

  routingPolicy(route: string, actor: string | null): string | undefined {
    return this.provider instanceof ShopAiKeyRouter ? this.provider.policy(route, actor) : this.provider instanceof OllamaProvider ? this.provider.policyFingerprint : undefined;
  }

  /**
   * Run a structured AI task with full provenance. Transactionally inserts
   * the run row, calls the provider (bounded retries), then finalizes the
   * run row. Throws the ORIGINAL error after recording the failure.
   */
  async generateStructuredWithRun<T>(params: AiInvocation<T>): Promise<AiOutcome<T>> {
    if (!this.provider) throw new AiProviderUnavailableError();
    const definition = businessAgent(params.feature);
    const route = definition?.id ?? (params.feature === 'agent.knowledge-assistant' ? 'knowledge-assistant' : params.feature);
    const actor = params.actorId ?? params.userId;
    const routingPolicy = this.routingPolicy(route, actor);
    params.routingPolicy = routingPolicy ?? params.routingPolicy;
    if (this.executions) {
      params.execution = await this.executions.prepare(params);
      params.signal = params.signal ? AbortSignal.any([params.signal, params.execution.signal]) : params.execution.signal;
    }
    if(params.execution&&definition)params.execution.strategy=this.strategies?.forFeature(params.feature)??'agentic';
    return definition
      ? this.business.run(definition, { ...params, routingPolicy }, invocation => this.generateRaw({ ...invocation, execution: params.execution }, route, actor))
      : this.generateRaw(params, route, actor);
  }

  private async generateRaw<T>(params: AiInvocation<T>, route: string, actor: string | null): Promise<AiOutcome<T>> {
    if (!this.provider) {
      throw new AiProviderUnavailableError();
    }
    params.signal?.throwIfAborted();
    const configured = this.provider instanceof GeminiProvider ? await this.runtime.effective() : null;
    const defaultRetries = configured?.policy.maxRetries ?? this.config.get<number>('ai.maxRetries', 2);
    const maxRetries = Math.min(defaultRetries, params.maxRetries ?? defaultRetries);
    const routed = this.provider instanceof ShopAiKeyRouter;
    const provider = this.provider instanceof ShopAiKeyRouter
      ? this.provider.resolve(route, actor, params.request, maxRetries > 0)
      : this.provider instanceof OllamaProvider ? this.provider.forRequest(params.request.task,params.execution)
      : configured && this.provider instanceof GeminiProvider ? this.provider.withRuntimeOptions(configured.policy) : this.provider;

    const startedAt = new Date();
    // Provenance row is written through a dedicated short transaction so a
    // provider outage still leaves an honest failed-run record (spec 39).
    const run = await this.dataSource.transaction(async (em) => {
      const row = em.create(AiRun, {
        feature: params.feature,
        provider: provider.name,
        model: provider.model,
        status: 'running',
        userId: params.userId,
        resourceType: params.resourceType,
        resourceId: params.resourceId,
        promptVersion: params.promptVersion,
        startedAt,
      });
      return em.save(row);
    });
    if(params.execution&&params.execution.mode!=='off')await this.dataSource.query('UPDATE ai_runs SET executionId=@1 WHERE id=@0',[run.id,params.execution.executionId]);

    const observed: { usage?: AiTokenUsage } = {};
    const request = { ...params.request, beforeDispatch:params.beforeDispatch, invocationRunId:run.id, observeUsage: (usage: AiTokenUsage) => { observed.usage = usage; params.request.observeUsage?.(usage); },
      ...(params.execution && this.executions ? { execution: { mode: params.execution.mode, root: params.execution,
        attempt: <R>(descriptor: import('./execution/execution-contracts').AttemptDescriptor, request: import('./ai-provider.interface').AiStructuredRequest<R>, operation: import('./execution/execution-contracts').AttemptOperation<R>) => this.executions!.attempt(params.execution!, descriptor, request, operation) } } : {}) };
    try {
      await params.onRunPersisted?.(run.id);
      const result = await withBoundedRetries(
        async attempt => { await params.beforeDispatch?.(); params.signal?.throwIfAborted(); return !routed && request.execution
          ? request.execution.attempt({ provider: provider.name, model: provider.model, phase: attempt ? 'retry' : params.promptVersion.endsWith('-repair1') ? 'repair' : 'initial' }, request, (bounded, signal) => provider.generateStructured(bounded,params.signal?AbortSignal.any([signal,params.signal]):signal))
          : provider.generateStructured(request, params.signal); },
        { signal: params.signal, maxRetries: routed ? 0 : maxRetries },
      );
      params.signal?.throwIfAborted();
      await this.runs.update({ id: run.id, status: 'running' }, {
        status: 'succeeded',
        provider: result.provider,
        model: result.model,
        completedAt: new Date(),
        latencyMs: result.latencyMs,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
      });
      const saved = await this.runs.findOneOrFail({ where: { id: run.id } });
      if (saved.status !== 'succeeded') throw new AiRunInterruptedError();
      return { data: result.data, run: saved, result };
    } catch (err) {
      const code = aiErrorCode(err);
      await this.runs.update({ id: run.id, status: 'running' }, {
        status: 'failed',
        completedAt: new Date(),
        latencyMs: Date.now() - startedAt.getTime(),
        errorCode: code,
        ...(observed.usage && {
          inputTokens: safeSqlTokens(observed.usage.inputTokens),
          outputTokens: safeSqlTokens(observed.usage.outputTokens),
        }),
      });
      const reason = err instanceof AiInvalidResponseError && /^(?:CV_QUALITY|GEMINI_COMPLETION|SHOPAIKEY_COMPLETION|SPRINT_PLAN)_[A-Z_]{1,40}$/.test(err.reason) ? ` (${err.reason})` : '';
      const reasoning = safeSqlTokens(observed.usage?.reasoningTokens ?? null);
      this.logger.warn(`AI run ${run.id} failed: ${code}${reason}${reasoning === null ? '' : ` reasoningTokens=${reasoning}`}`);
      throw err;
    }
  }

  /** Server-only root preparation for durable graph decisions; no HTTP DTO exposes these limits. */
  async prepareExecution<T>(params: AiInvocation<T>) { return this.executions?.prepare(params); }

  async cancelExecution(actorId: string, executionId: string) { await this.executions?.cancel(actorId, executionId); }
  async guardDomainCommit(em:Pick<import('typeorm').EntityManager,'query'>,runId:string|null|undefined){
    try{await this.executions?.guardDomainCommit(em,runId);}catch(error){throw new ServiceUnavailableException({code:aiErrorCode(error),message:'The AI execution was cancelled, expired or could not be verified before saving its result.'});}
  }
  /** A preview/read-only response is the final output boundary of that feature. */
  async acceptReadOnlyOutcome(runId:string|undefined){
    if(this.config.get<string>('AI_EXECUTION_MODE','off')==='enforce')await this.dataSource.transaction(em=>this.guardDomainCommit(em,runId));
  }
  async bindExecution(root: import('./execution/execution-contracts').AiExecutionEnvelope | undefined, agentRunId: string, deadline?: Date,leaseOwner?:string) { await this.executions?.bind(root,agentRunId,deadline,leaseOwner); }
  async consumeExecution(root: import('./execution/execution-contracts').AiExecutionEnvelope | undefined, kind:'step'|'tool') { await this.executions?.consume(root,kind); }
}

function safeSqlTokens(value: number | null): number | null {
  return value !== null && Number.isInteger(value) && value >= 0 && value <= 2_147_483_647 ? value : null;
}
