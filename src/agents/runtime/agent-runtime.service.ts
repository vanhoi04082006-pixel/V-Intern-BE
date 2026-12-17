import { HttpException, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { AsyncLocalStorageProviderSingleton } from 'langsmith/singletons/traceable';
import { AiService } from '../../ai/ai.service';
import { aiErrorCode, AiProviderTimeoutError, isRetryableAiError } from '../../ai/ai-errors';
import { withTimeout } from '../../ai/ai-retry';
import { AgentRuntimeError } from '../contracts/agent-errors';
import { agentDecisionJsonSchema, agentInputSchema, groundedOutput, knowledgeAssistant, KNOWLEDGE_ASSISTANT_PROMPT, validateAgentDecision,
  type AgentAnswer, type AgentDecision, type AgentObservation } from '../definitions/knowledge-assistant.definition';
import { AgentStateStore, type AgentRunRecord } from './agent-state.store';
import { SqlAgentCheckpointer } from './sql-agent-checkpointer';
import { KnowledgeAgentTools } from './knowledge-agent.tools';
import { AgentTelemetry } from './agent-telemetry.service';
import { ConfigService } from '@nestjs/config';
import { DomainWorkers } from '../../operations/domain-workers.service';

const graphState = Annotation.Root({ question: Annotation<string>, observations: Annotation<AgentObservation[]>, decision: Annotation<AgentDecision>, answer: Annotation<AgentAnswer> });
const { budget } = knowledgeAssistant;
/** One read-only Agent is the acceptance slice. Existing business AIs migrate separately. */
@Injectable()
export class AgentRuntimeService implements OnModuleInit, OnModuleDestroy {
  private recovery?: ReturnType<typeof setInterval>;
  private readonly active = new Set<string>();
  private stopping = false;
  private recovering = false;
  constructor(private readonly state: AgentStateStore, private readonly tools: KnowledgeAgentTools, private readonly ai: AiService, private readonly telemetry: AgentTelemetry,
    private readonly config: ConfigService = new ConfigService(), private readonly workers: DomainWorkers = new DomainWorkers(state.db, config)) {
    this.workers.register('knowledge_recovery', this.config.get('NODE_ENV') !== 'test' && this.config.get('KNOWLEDGE_RECOVERY_WORKER_ENABLED', 'true') === 'true', 4);
  }
  onModuleInit() {
    if (this.config.get('NODE_ENV') === 'test' || this.config.get('KNOWLEDGE_RECOVERY_WORKER_ENABLED', 'true') !== 'true') return;
    this.recovery = setInterval(() => { void this.recover().catch(() => undefined); }, 15000);
    this.recovery.unref();
  }
  async onModuleDestroy() {
    this.stopping = true; this.workers.observe('knowledge_recovery', this.active.size, true);
    if (this.recovery) clearInterval(this.recovery);
    const deadline = Date.now() + 25000;
    while ((this.active.size || this.recovering) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  }
  async create(actor: string, raw: Record<string, unknown>) {
    const keys = Object.keys(raw);
    if (keys.some(key => !['requestId', 'question', 'roleCode'].includes(key)) || typeof raw.requestId !== 'string') throw new AgentRuntimeError('AGENT_INPUT_INVALID');
    const parsed = agentInputSchema.safeParse({ question: raw.question, ...(raw.roleCode === undefined ? {} : { roleCode: raw.roleCode }) });
    if (!parsed.success) throw new AgentRuntimeError('AGENT_INPUT_INVALID');
    await this.tools.authorize(actor, parsed.data.roleCode);
    const row = await this.state.create({ actorId: actor, requestId: raw.requestId, agentId: knowledgeAssistant.id, agentVersion: knowledgeAssistant.version,
      promptVersion: knowledgeAssistant.promptVersion, policyVersion: this.ai.routingPolicy('knowledge-assistant', actor) ?? knowledgeAssistant.policyVersion, input: parsed.data });
    return this.view(row);
  }
  private async knowledgeRun(actor: string, id: string) {
    await this.tools.authorize(actor);
    const row = await this.state.get(actor, id);
    if (row.agentId !== knowledgeAssistant.id) throw new AgentRuntimeError('AGENT_RUN_NOT_FOUND');
    return row;
  }
  async get(actor: string, id: string) { return this.view(await this.knowledgeRun(actor, id)); }
  async cancel(actor: string, id: string) {
    await this.knowledgeRun(actor, id);
    const cancelled=await this.state.cancel(actor,id);
    if(cancelled.status==='cancelled')await this.ai.cancelExecution?.(actor,id);
    return this.view(cancelled);
  }
  private async view(row: AgentRunRecord) {
    let waitingForWorkerControl: boolean | null = null;
    if (row.status === 'queued' || row.status === 'failed' && row.retryable) {
      try { waitingForWorkerControl = !await this.workers.canPoll('knowledge_recovery'); } catch { /* Unknown availability is not an AI rejection. */ }
    }
    return { id: row.id, requestId: row.requestId, agentId: row.agentId, agentVersion: row.agentVersion, status: row.status, steps: row.stepCount, attempts: row.attempts,
      inputTokens: row.inputTokens, outputTokens: row.outputTokens, errorCode: row.errorCode, retryable: row.retryable,
      output: row.outputJson ? JSON.parse(row.outputJson) as AgentAnswer : null, createdAt: row.createdAt, updatedAt: row.updatedAt, deadlineAt: row.deadlineAt, waitingForWorkerControl };
  }
  async recover() {
    if (this.stopping || this.recovering) return;
    this.recovering = true;
    try {
      // Existing expiry maintenance remains active even when new claims are paused.
      const rows = await this.state.recoverable();
      if (!await this.workers.canPoll('knowledge_recovery')) return;
      for (const row of rows) {
        if (this.stopping || this.active.size >= 4) break;
        if (!this.active.has(row.id.toLowerCase())) void this.execute(row.actorId, row.id).catch(() => undefined);
      }
    } finally { this.recovering = false; }
  }
  async execute(actor: string, id: string, resume = false) {
    if (this.stopping) throw new AgentRuntimeError('AGENT_WORKER_STOPPING', true);
    const key = id.toLowerCase();
    if (this.active.has(key)) throw new AgentRuntimeError('AGENT_RUN_BUSY', true);
    if (this.active.size >= 4) throw new AgentRuntimeError('AGENT_WORKER_BUSY', true);
    this.active.add(key); this.workers.observe('knowledge_recovery', this.active.size, false, true);
    try { await this.executeRun(actor, id, resume); }
    finally { this.active.delete(key); this.workers.observe('knowledge_recovery', this.active.size, this.stopping); }
  }
  async assertWorkerAvailable() {
    if (this.stopping) throw new AgentRuntimeError('AGENT_WORKER_STOPPING', true);
    if (this.active.size >= 4) throw new AgentRuntimeError('AGENT_WORKER_BUSY', true);
    if (!await this.workers.canPoll('knowledge_recovery')) throw new AgentRuntimeError('AGENT_WORKER_PAUSED', true);
  }
  private async executeRun(actor: string, id: string, resume: boolean) {
    const row = await this.state.get(actor, id), input = agentInputSchema.parse(JSON.parse(row.inputJson) as unknown);
    await this.tools.authorize(actor, input.roleCode);
    const policy = this.ai.routingPolicy('knowledge-assistant', actor) ?? knowledgeAssistant.policyVersion;
    if (row.agentId !== knowledgeAssistant.id || row.agentVersion !== knowledgeAssistant.version || row.promptVersion !== knowledgeAssistant.promptVersion || row.policyVersion !== policy) throw new AgentRuntimeError('AGENT_VERSION_UNAVAILABLE');
    if (!await this.workers.canPoll('knowledge_recovery')) throw new AgentRuntimeError('AGENT_WORKER_PAUSED', true);
    const lease = await this.state.claim(id, 60000, resume, this.workers);
    const heartbeat = setInterval(() => { void this.state.heartbeat(lease, 60000).catch(() => undefined); }, 10000); heartbeat.unref();
    const began = Date.now();
    try {
      const execution=await this.ai.prepareExecution?.({feature:'agent.knowledge-assistant',userId:actor,resourceType:'agent_run',resourceId:id,promptVersion:row.promptVersion,
        routingPolicy:policy,request:{task:'knowledge-agent-decision',systemPrompt:KNOWLEDGE_ASSISTANT_PROMPT,input:{question:input.question,roleCode:input.roleCode??null},schemaName:'AgentDecision',validate:raw=>raw}});
      await this.ai.bindExecution?.(execution,id,new Date(row.deadlineAt),lease.owner);
      if(execution){execution.agentId=knowledgeAssistant.id;execution.strategy='agentic';}
      await this.telemetry.record(id, 'started', { promptVersion: row.promptVersion, policyVersion: row.policyVersion, status: 'running' });
      const saver = new SqlAgentCheckpointer(this.state, lease), config = { configurable: { thread_id: id }, recursionLimit: budget.maxSteps + 2 };
      const builder = new StateGraph(graphState)
        .addNode('decide', async (data, options) => {
          await this.tools.revalidate(actor,input.roleCode,data.observations);
          const modelInput = { question: data.question, observations: data.observations };
          const decide = async (systemPrompt: string, promptVersion: string, maxRetries: number) => {
             await this.ai.consumeExecution?.(execution,'step');
            options?.signal?.throwIfAborted();
            // Each attempt gets its own durable step and token reservation.
            const reservation = (Buffer.byteLength(systemPrompt + JSON.stringify(modelInput), 'utf8') + budget.maxOutputTokens) * (maxRetries + 1);
            await this.state.consume(lease, budget, reservation);
            return this.ai.generateStructuredWithRun({ feature: 'agent.knowledge-assistant', userId: actor, resourceType: 'agent_run', resourceId: id,
              promptVersion, maxRetries, execution, signal: options?.signal, request: { task: 'knowledge-agent-decision', systemPrompt,
                input: modelInput, schemaName: 'AgentDecision', outputSchema: agentDecisionJsonSchema, validate: validateAgentDecision, modelOptions: { temperature: 0.1, maxOutputTokens: budget.maxOutputTokens } } });
          };
          let result;
          try {
            result = await decide(KNOWLEDGE_ASSISTANT_PROMPT, row.promptVersion, budget.maxRetries);
          } catch (error) {
            if (!(error instanceof AgentRuntimeError) || error.code !== 'AGENT_DECISION_INVALID') throw error;
            const repair = 'The last response violated the decision shape. Include all six fields and no extras. Example for a career catalog read: {"action":"tool","toolName":"career_role","query":"","answer":"","citationIds":[],"insufficientEvidence":false}. For a final answer set toolName to "none" and query to "". Follow the existing scope and citation requirements.';
            result = await decide(KNOWLEDGE_ASSISTANT_PROMPT + '\n' + repair, row.promptVersion + '-repair1', 0);
          }
          await this.state.recordUsage(lease, result.result.inputTokens, result.result.outputTokens);
          await this.telemetry.record(id, 'model', { model: result.result.model, requestedModel: result.result.requestedModel, provider: result.result.provider, fallbackUsed: result.result.fallbackUsed, estimatedMicrocredits: result.result.estimatedMicrocredits, inputTokens: result.result.inputTokens, outputTokens: result.result.outputTokens, latencyMs: result.result.latencyMs });
          return { decision: validateAgentDecision(result.data) };
        })
        .addNode('read', async data => {
          await this.ai.consumeExecution?.(execution,'tool');
          if (data.observations.length >= budget.maxToolCalls) throw new AgentRuntimeError('AGENT_TOOL_BUDGET');
          await this.state.consume(lease, budget, 0);
          const observation = await this.tools.invoke(lease, input.roleCode, data.decision, `decision-${data.observations.length + 1}`);
          await this.telemetry.record(id, 'tool', { evidenceCount: observation.evidence.length, knowledgeHashes: observation.evidence.map(item => item.sha256) });
          return { observations: [...data.observations, observation] };
        })
        .addNode('finish', async data => {await this.tools.revalidate(actor,input.roleCode,data.observations);return {answer:groundedOutput(data.decision,data.observations)};})
        .addEdge(START, 'decide').addConditionalEdges('decide', data => data.decision.action === 'tool' ? 'read' : 'finish', ['read', 'finish'])
        .addEdge('read', 'decide').addEdge('finish', END);
      const graph = builder.compile({ checkpointer: saver });
      const output = await new Promise<typeof graphState.State>((resolve, reject) => {
        AsyncLocalStorageProviderSingleton.getInstance().run({ tracingEnabled: false }, () => {
          void withTimeout(async (signal) => {
            const invocation = { ...config, signal };
            const checkpoint = await saver.getTuple(invocation);
            signal.throwIfAborted();
            return graph.invoke(checkpoint ? null : { question: input.question, observations: [] }, invocation);
          }, Math.max(1, Math.min(budget.maxDurationMs, new Date(row.deadlineAt).getTime() - Date.now()))).then(resolve, reject);
        });
      });
      await this.tools.revalidate(actor,input.roleCode,output.observations);
      await this.state.complete(lease, output.answer,execution);
      await this.telemetry.record(id, 'succeeded', { status: 'succeeded', latencyMs: Date.now() - began });
    } catch (error) {
      const current = await this.state.get(actor, id);
      if (current.status === 'cancelled') { await this.telemetry.record(id, 'cancelled', { status: 'cancelled' }); return; }
      if (current.status === 'succeeded') return; // A telemetry outage cannot turn a completed run into failure.
      const code = error instanceof AgentRuntimeError ? error.code : error instanceof AiProviderTimeoutError ? 'AGENT_TIMEOUT' : error instanceof HttpException ? 'AGENT_SCOPE_DENIED' : aiErrorCode(error);
      const retryable = isRetryableAiError(error);
      // A fenced worker may not overwrite its successor's state.
      if (current.leaseOwner?.toLowerCase() === lease.owner.toLowerCase()) {
        const expired = new Date(current.deadlineAt).getTime() <= Date.now();
        if (expired) await this.state.expire(lease); else await this.state.fail(lease, code, retryable);
        await this.telemetry.record(id, 'failed', { status: 'failed', errorCode: expired ? 'AGENT_RUN_EXPIRED' : code, latencyMs: Date.now() - began });
      }
    } finally { clearInterval(heartbeat); }
  }
}
