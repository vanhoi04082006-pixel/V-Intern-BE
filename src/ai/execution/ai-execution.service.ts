import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { AiInvocation } from '../ai-invocation';
import type {EntityManager}from'typeorm';
import type { AiStructuredRequest, AiStructuredResult } from '../ai-provider.interface';
import { AiGatewayBudgetError, AiRunInterruptedError } from '../ai-errors';
import {withTimeout}from'../ai-retry';
import { AI_LEDGER, type AiExecutionEnvelope, type AiLedgerPort, type AttemptDescriptor, type AttemptOperation, type AttemptQuote, type UsageReceipt } from './execution-contracts';

export const executionHash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function integer(config: ConfigService, key: string, fallback: number, max = 10_000_000): number {
  const value = Number(config.get<unknown>(key, fallback));
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new Error(`Invalid ${key}.`);
  return value;
}
function token(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0; }
type Rate = { inputMicrosPerMillion: string; outputMicrosPerMillion: string };
type RateCard = { version: string; unit: string; rates: Record<string, Rate> };
function rateCard(config: ConfigService): RateCard | null {
  const raw = config.get<string>('AI_EXECUTION_RATE_CARD_JSON'); if (!raw) return null;
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object') throw new Error('Invalid AI execution rate card.');
  const x = parsed as Record<string, unknown>;
  if (typeof x.version !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(x.version) || typeof x.unit !== 'string' || !['gateway_microcredit', 'usd_micro', 'operator_credit'].includes(x.unit) || !x.rates || typeof x.rates !== 'object' || Array.isArray(x.rates)) throw new Error('Invalid AI execution rate card.');
  const rates = x.rates as Record<string, Rate>;
  if (Object.keys(rates).length > 64 || Object.entries(rates).some(([key, rate]) => !/^[a-zA-Z0-9:/._-]{1,160}$/.test(key) || !rate || !/^\d{1,18}$/.test(rate.inputMicrosPerMillion) || !/^\d{1,18}$/.test(rate.outputMicrosPerMillion))) throw new Error('Invalid AI execution rate card.');
  return { version: x.version, unit: x.unit, rates };
}
@Injectable()
export class AiExecutionService {
  private readonly card: RateCard | null;
  private readonly active = new Map<string, AiExecutionEnvelope>();
  private inFlight = 0;
  private readonly queue: symbol[] = [];
  constructor(private readonly config: ConfigService, @Optional() @Inject(AI_LEDGER) private readonly ledger?: AiLedgerPort) { this.card = rateCard(config); }

  async prepare<T>(params: AiInvocation<T>): Promise<AiExecutionEnvelope> {
    if (params.execution) { params.execution.signal.throwIfAborted(); return params.execution; }
    const mode = this.config.get<string>('AI_EXECUTION_MODE', 'off');
    if (!['off', 'shadow', 'enforce'].includes(mode)) throw new Error('Invalid AI_EXECUTION_MODE.');
    if (mode !== 'off' && !this.ledger) throw new AiGatewayBudgetError();
    const id = params.executionSeedId ?? randomUUID(), controller = new AbortController();
    if(!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id))throw new AiRunInterruptedError();
    const signal = params.signal ? AbortSignal.any([controller.signal, params.signal]) : controller.signal;
    const hash = executionHash({ input: params.request.input, schema: params.request.outputSchema, prompt: params.promptVersion, resource: params.resourceId });
    const budget = String(this.config.get<string>('AI_EXECUTION_MAX_COST_MICROS', '1000000000'));
    if (!/^\d{1,18}$/.test(budget)) throw new Error('Invalid AI_EXECUTION_MAX_COST_MICROS.');
    const envelope: AiExecutionEnvelope = {
      requestId: id, workflowId: id, budgetRootId: id, executionId: id, actorId: params.actorId ?? params.userId,
      featureId: params.feature, agentId: null, resourceId: params.resourceId, resourceType: params.resourceType,
      resourceVersion: String(params.request.input.revision ?? params.request.input.version ?? hash), contextHash: hash, contextGeneration: 0,
      strategy: 'structured', promptVersion: params.promptVersion, policyVersion: params.routingPolicy ?? 'ai-execution-v1',
      deadline: new Date(Date.now() + integer(this.config, 'AI_EXECUTION_DEADLINE_MS', 180000, 600000)).toISOString(), leaseGeneration: 1,
      mode: mode as AiExecutionEnvelope['mode'], controller, signal,
      limits: Object.freeze({ maximumAttempts: integer(this.config, 'AI_EXECUTION_MAX_ATTEMPTS', 24, 128), maximumSteps: integer(this.config, 'AI_EXECUTION_MAX_STEPS', 24, 128), maximumToolCalls: integer(this.config, 'AI_EXECUTION_MAX_TOOLS', 6, 32), maximumPayloadBytes: integer(this.config, 'AI_EXECUTION_MAX_PAYLOAD_BYTES', 24 * 1024 * 1024, 32 * 1024 * 1024), maximumInputTokens: integer(this.config, 'AI_EXECUTION_MAX_INPUT_TOKENS', 1000000), maximumOutputTokens: integer(this.config, 'AI_EXECUTION_MAX_OUTPUT_TOKENS', 32000, 32000), maximumTotalTokens: integer(this.config, 'AI_EXECUTION_MAX_TOTAL_TOKENS', 4000000), estimatedCostBudget: budget, maximumConcurrent: integer(this.config, 'AI_EXECUTION_CONCURRENCY', 8, 64), queueLimit: integer(this.config, 'AI_EXECUTION_QUEUE_LIMIT', 32, 256) }),
      correlation: Object.freeze({ environment: this.config.get<string>('NODE_ENV', 'development'), releasePairId: this.config.get<string>('AI_RELEASE_PAIR_ID', 'unqualified') }),
      capabilities: Object.freeze({ input: params.request.document ? 'pdf' : 'text', structuredOutput: true, streaming: false, tokenEnforcement: 'estimate', rateCardVersion: this.card?.version ?? 'unpriced',rateCardHash:executionHash(this.card), creditUnit: this.card?.unit ?? 'unknown' }),
      counters: { attempts: 0, steps: 0, tools: 0, heldTokens: 0, actualTokens: 0 },
    };
    if(params.executionDeadlineAt){const deadline=Date.parse(params.executionDeadlineAt);if(!Number.isFinite(deadline))throw new AiRunInterruptedError();if(deadline<Date.parse(envelope.deadline))envelope.deadline=new Date(deadline).toISOString();}
    params.execution = envelope;
    if (mode !== 'off') await this.ledger!.open(envelope);
    return envelope;
  }
  async consume(root: AiExecutionEnvelope | undefined, kind: 'step' | 'tool'): Promise<void> {
    if (!root) return; this.assertLocal(root);
    const field = kind === 'tool' ? 'tools' : 'steps', limit = kind === 'tool' ? root.limits.maximumToolCalls : root.limits.maximumSteps;
    if (root.counters[field] >= limit) throw new AiGatewayBudgetError();
    root.counters[field]=root.mode!=='off'&&this.ledger?.consume?await this.ledger.consume(root,kind):root.counters[field]+1;
  }
  private assertLocal(root: AiExecutionEnvelope): void {
    root.signal.throwIfAborted();
    if (Date.parse(root.deadline) <= Date.now()) { root.controller.abort(new AiRunInterruptedError()); throw new AiRunInterruptedError(); }
  }
  private cost(descriptor: AttemptDescriptor, input: number, output: number): string | null {
    const rate = this.card?.rates[`${descriptor.provider}:${descriptor.model}`];
    return rate ? ((BigInt(input) * BigInt(rate.inputMicrosPerMillion) + BigInt(output) * BigInt(rate.outputMicrosPerMillion) + 999999n) / 1000000n).toString() : null;
  }
  private async slot(root: AiExecutionEnvelope): Promise<() => void> {
    if (this.queue.length >= root.limits.queueLimit) throw new AiGatewayBudgetError();
    const ticket = Symbol(); this.queue.push(ticket);
    try {
      while (this.queue[0] !== ticket || this.inFlight >= root.limits.maximumConcurrent) { this.assertLocal(root); await delay(20, undefined, { signal: root.signal }); }
      this.assertLocal(root); this.queue.shift(); this.inFlight++;
      return () => { this.inFlight--; };
    } catch (error) { const at = this.queue.indexOf(ticket); if (at >= 0) this.queue.splice(at, 1); throw error; }
  }
  async attempt<T>(root: AiExecutionEnvelope, descriptor: AttemptDescriptor, request: AiStructuredRequest<T>, operation: AttemptOperation<T>): Promise<AiStructuredResult<T>> {
    const releaseSlot = await this.slot(root);
    try { return await this.execute(root, descriptor, request, operation); } finally { releaseSlot(); }
  }
  private async execute<T>(root: AiExecutionEnvelope, descriptor: AttemptDescriptor, request: AiStructuredRequest<T>, operation: AttemptOperation<T>): Promise<AiStructuredResult<T>> {
    this.assertLocal(root);
    const textBytes=Buffer.byteLength(JSON.stringify([request.systemPrompt, request.input, request.outputSchema]), 'utf8');
    const bytes=textBytes+Math.ceil((request.document?.data.length??0)/3)*4;
    const output = Math.min(request.modelOptions?.maxOutputTokens ?? 6000, root.limits.maximumOutputTokens);
    const pages=request.document?(request.document.pageCount??Math.max(1,Math.ceil(request.document.data.length/65536))):0;
    if(!Number.isSafeInteger(pages)||pages<0||pages>1000)throw new AiGatewayBudgetError();
    const input = textBytes + pages * 4096; // admission estimate, NOT hard token/billing guarantee
    if (bytes > root.limits.maximumPayloadBytes || input > root.limits.maximumInputTokens || root.counters.attempts >= root.limits.maximumAttempts || root.counters.heldTokens + root.counters.actualTokens + input + output > root.limits.maximumTotalTokens) throw new AiGatewayBudgetError();
    const cost = this.cost(descriptor, input, output);
    if (root.mode === 'enforce' && cost === null) throw new AiGatewayBudgetError();
    const quote: AttemptQuote = { inputTokens: input, outputTokens: output, costMicros: cost ?? '0', creditUnit: this.card?.unit ?? 'unknown', rateCardVersion: this.card?.version ?? 'unpriced' };
    const permit = root.mode === 'off' ? { attemptId: randomUUID(), reservationId: randomUUID(), generation: root.leaseGeneration, executionId: root.executionId, quote } : await this.ledger!.reserve(root, descriptor, quote, randomUUID());
    root.counters.attempts++; root.counters.heldTokens += input + output;
    let usage: UsageReceipt | undefined, dispatched = false;
    const local = new AbortController(), signal = AbortSignal.any([root.signal, local.signal]);
    const timer = setTimeout(() => local.abort(new AiRunInterruptedError()), Math.max(1, Date.parse(root.deadline) - Date.now()));
    const observer = root.mode !== 'off' ? setInterval(() => { void this.ledger!.assertActive(root).catch(() => local.abort(new AiRunInterruptedError())); }, 500) : undefined;
    observer?.unref(); this.active.set(root.executionId.toLowerCase(), root);if(root.agentRunId)this.active.set(root.agentRunId.toLowerCase(),root);
    try {
      this.assertLocal(root); if (root.mode !== 'off') await this.ledger!.assertActive(root);
      if (root.mode !== 'off') await this.ledger!.dispatch(permit);
      signal.throwIfAborted(); dispatched = true;
      const bounded={ ...request, modelOptions: { ...request.modelOptions, maxOutputTokens: output }, observeUsage: (value:UsageReceipt) => { usage = value; request.observeUsage?.(value); } };
      const result = await withTimeout(child=>operation(bounded,child),Math.max(1,Date.parse(root.deadline)-Date.now()),signal);
      usage = { ...result, actualModel: result.reportedModel ?? result.model };
      if(root.mode!=='off')await this.ledger!.assertActive(root);
      signal.throwIfAborted(); return result;
    } finally {
      clearTimeout(timer); if (observer) clearInterval(observer); this.active.delete(root.executionId.toLowerCase());if(root.agentRunId)this.active.delete(root.agentRunId.toLowerCase());
      if (!dispatched) { if (root.mode !== 'off') await this.ledger!.release(permit); root.counters.heldTokens -= input + output; }
      else if (usage && token(usage.inputTokens) && token(usage.billedOutputTokens ?? usage.outputTokens)) {
        const billed = (usage.billedOutputTokens ?? usage.outputTokens)!;
        usage.costMicros = this.cost({ ...descriptor, model: usage.actualModel ?? descriptor.model }, usage.inputTokens, billed);
        if (root.mode !== 'off') await this.ledger!.settle(permit, usage, executionHash({ input: usage.inputTokens, output: usage.outputTokens, billed: usage.billedOutputTokens ?? null, model: usage.actualModel ?? null, cost: usage.costMicros }));
        root.counters.heldTokens -= input + output; root.counters.actualTokens += usage.inputTokens + billed;
      } else if (root.mode !== 'off') await this.ledger!.unknown(permit, 'AI_USAGE_UNKNOWN');
    }
  }
  async cancel(actorId: string, executionId: string): Promise<void> {
    if(this.config.get<string>('AI_EXECUTION_MODE','off')!=='off')await this.ledger?.cancel?.(actorId, executionId);
    const root = this.active.get(executionId.toLowerCase()); if (root?.actorId?.toLowerCase() === actorId.toLowerCase()) root.controller.abort(new AiRunInterruptedError());
  }
  /** Called inside the existing domain transaction, after its own resource lock.
   * Root cancellation and this commit serialize on the same SQL row. */
  async guardDomainCommit(em:Pick<EntityManager,'query'>,aiRunId:string|null|undefined):Promise<void>{
    if(this.config.get<string>('AI_EXECUTION_MODE','off')!=='enforce')return;
    if(!aiRunId)throw new AiRunInterruptedError();
    const [row]:Array<{id:string;status:string;cancelRequestedAt:Date|null;expired:number}>=await em.query(`SELECT e.id,e.status,e.cancelRequestedAt,
      CASE WHEN e.deadlineAt<=SYSUTCDATETIME() THEN 1 ELSE 0 END expired FROM ai_executions e WITH(UPDLOCK,HOLDLOCK)
      JOIN ai_runs a ON a.executionId=e.id WHERE a.id=@0`,[aiRunId]);
    if(!row||row.cancelRequestedAt||!['active','validated','committed'].includes(row.status))throw new AiRunInterruptedError();
    if(row.status==='committed')return; // The original commit already won; domain idempotency still applies.
    if(row.expired)throw new AiRunInterruptedError();
    await em.query("UPDATE ai_executions SET status='committed',updatedAt=SYSUTCDATETIME() WHERE id=@0",[row.id]);
  }
  async bind(root: AiExecutionEnvelope | undefined, agentRunId: string, deadline?: Date,leaseOwner?:string): Promise<void> {
    if(!root)return;
    root.agentRunId=agentRunId;root.agentLeaseOwner=leaseOwner;
    if(deadline&&deadline.getTime()<Date.parse(root.deadline))root.deadline=deadline.toISOString();
    if(root.mode!=='off')await this.ledger?.bind?.(root,agentRunId);
    else {root.executionId=agentRunId.toLowerCase();root.workflowId=root.executionId;root.budgetRootId=root.executionId;}
  }
}
