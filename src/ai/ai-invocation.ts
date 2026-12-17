import type {
  AiStructuredRequest,
  AiStructuredResult,
} from "./ai-provider.interface";
import type { AiRun } from "./entities/ai-run.entity";
import type { AiExecutionEnvelope } from './execution/execution-contracts';
export interface AiInvocation<T> {
  feature: string;
  userId: string | null;
  actorId?: string;
  intentId?: string;
  /** Server-owned durable business identities; metadata only, never model input. */
  businessJobId?: string;
  businessAttemptId?: string;
  /** Trusted domain journal hook, awaited before provider dispatch. Never exposed in an HTTP DTO or model request. */
  onRunPersisted?: (runId:string)=>Promise<void>;
  /** Trusted domain fence, rechecked by adapters immediately before each inference POST (including admission waits/retries). */
  beforeDispatch?: ()=>Promise<void>;
  resourceType: string;
  resourceId: string;
  promptVersion: string;
  maxRetries?: number;
  /** Server-owned deployed model policy. Checkpoint owners verify it on resume. */
  routingPolicy?: string;
  signal?: AbortSignal;
  /** Shared server-owned budget root, never accepted from public DTOs. */
  execution?: AiExecutionEnvelope;
  /** Server-only durable identity/deadline, e.g. an accepted FIFO message; no caller-controlled quota. */
  executionSeedId?: string;
  executionDeadlineAt?: string;
  request: AiStructuredRequest<T>;
}
export interface AiOutcome<T> {
  data: T;
  run: AiRun;
  result: AiStructuredResult<T>;
}
export type AiTransport = <T>(params: AiInvocation<T>) => Promise<AiOutcome<T>>;
