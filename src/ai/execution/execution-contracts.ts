import type { AiStructuredRequest, AiStructuredResult, AiTokenUsage } from '../ai-provider.interface';
export type ExecutionMode = 'off' | 'shadow' | 'enforce';
export type ExecutionStrategy = 'deterministic' | 'structured' | 'agentic';
export type AttemptPhase = 'initial' | 'decision' | 'answer' | 'retry' | 'fallback' | 'repair';
export interface ExecutionLimits {
  maximumAttempts: number; maximumSteps: number; maximumToolCalls: number;
  maximumPayloadBytes: number; maximumInputTokens: number; maximumOutputTokens: number; maximumTotalTokens: number;
  estimatedCostBudget: string; maximumConcurrent: number; queueLimit: number;
}
/** Internal server-owned root; never deserialize this shape from a public DTO. */
export interface AiExecutionEnvelope {
  requestId: string; workflowId: string; budgetRootId: string; executionId: string;
  actorId: string | null; featureId: string; agentId: string | null; resourceId: string; resourceType: string;
  resourceVersion: string; contextHash: string; contextGeneration: number; strategy: ExecutionStrategy;
  promptVersion: string; policyVersion: string; deadline: string; leaseGeneration: number;
  agentRunId?: string;
  agentLeaseOwner?: string;
  mode: ExecutionMode; limits: Readonly<ExecutionLimits>;
  correlation: Readonly<{ environment: string; releasePairId: string }>;
  capabilities: Readonly<{ input: 'text' | 'pdf'; structuredOutput: true; streaming: false; tokenEnforcement: 'estimate'; rateCardVersion: string;rateCardHash:string; creditUnit: string }>;
  controller: AbortController; signal: AbortSignal;
  counters: { attempts: number; steps: number; tools: number; heldTokens: number; actualTokens: number };
}
export interface AttemptDescriptor { provider: string; model: string; phase: AttemptPhase }
export interface AttemptQuote { inputTokens: number; outputTokens: number; costMicros: string; creditUnit: string; rateCardVersion: string }
export interface AttemptReservation { attemptId: string; reservationId: string; generation: number; executionId: string; quote: AttemptQuote;agentRunId?:string;agentLeaseOwner?:string }
export interface UsageReceipt extends AiTokenUsage { actualModel?: string | null; costMicros?: string | null; provenance?: 'provider_report' | 'invoice_reconciled' | 'unknown' }
export interface AiLedgerPort {
  open(envelope: AiExecutionEnvelope): Promise<void>;
  reserve(envelope: AiExecutionEnvelope, descriptor: AttemptDescriptor, quote: AttemptQuote, key: string): Promise<AttemptReservation>;
  dispatch(permit: AttemptReservation): Promise<void>;
  settle(permit: AttemptReservation, receipt: UsageReceipt, fingerprint: string): Promise<void>;
  unknown(permit: AttemptReservation, safeCode: string): Promise<void>;
  release(permit: AttemptReservation): Promise<void>;
  assertActive(envelope: AiExecutionEnvelope): Promise<void>;
  consume?(envelope: AiExecutionEnvelope, kind: 'step' | 'tool'): Promise<number>;
  cancel?(actorId: string, executionId: string): Promise<void>;
  bind?(root: AiExecutionEnvelope, agentRunId: string): Promise<void>;
}
export const AI_LEDGER = 'AI_EXECUTION_LEDGER';
export type AttemptOperation<T> = (request: AiStructuredRequest<T>, signal: AbortSignal) => Promise<AiStructuredResult<T>>;
