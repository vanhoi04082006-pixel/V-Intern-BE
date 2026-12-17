/**
 * AI CORE (Phase 4, spec 21/22) — provider abstraction.
 *
 * Domain services (recruitment) NEVER know a vendor's HTTP format: they
 * call `AiService.generateStructuredWithRun(...)` which resolves the
 * configured provider, applies timeout/retry, validates the structured
 * payload through a domain-supplied validator and persists an AIRun
 * provenance row.
 *
 * IMPLEMENTED REAL PROVIDERS (spec 23): `gemini`
 * (src/ai/providers/gemini.provider.ts) — environment-configured
 * (AI_PROVIDER/AI_API_KEY/AI_MODEL). When AI_PROVIDER is unset the token
 * resolves to NULL and every call fails honestly with
 * AI_PROVIDER_UNAVAILABLE — production NEVER silently falls back to fake
 * scores (spec 25). A deterministic TestAIProvider exists ONLY inside
 * test suites and overrides this token there (spec 24/25/60).
 */

/** Nest DI token holding the resolved AiProvider (or null = unconfigured). */
export const AI_PROVIDER_TOKEN = 'AI_PROVIDER';

/** Transport signature injected into providers (mockable in unit tests). */
export type AiFetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<Pick<Response, 'status' | 'ok' | 'headers' | 'body'>>;

export interface AiModelOptions {
  temperature?: number;
  maxOutputTokens?: number;
  /** Limit reasoning for bounded JSON tasks on providers/models that support it. */
  thinkingLevel?: 'low';
}

export interface AiStructuredRequest<T> {
  /** Internal provenance identity, overwritten by AiService; never a client-controlled DTO. */
  invocationRunId?: string;
  /** Server-only business fence. Never serialize this callback into provider payloads. */
  beforeDispatch?: ()=>Promise<void>;
  /** Server-injected attempt boundary. Routers must meter each retry/fallback dispatch through it. */
  execution?: {
    mode: import('./execution/execution-contracts').ExecutionMode;
    root: import('./execution/execution-contracts').AiExecutionEnvelope;
    attempt: <R>(descriptor: import('./execution/execution-contracts').AttemptDescriptor, request: AiStructuredRequest<R>, operation: import('./execution/execution-contracts').AttemptOperation<R>) => Promise<AiStructuredResult<R>>;
  };
  /** Stable logical task name (provenance/telemetry only). */
  task: string;
  /** Full system prompt — stays server-side, never returned by any API. */
  systemPrompt: string;
  /** Structured user input (serialized to JSON by the provider adapter). */
  input: Record<string, unknown>;
  document?: { mimeType: 'application/pdf'; data: Buffer; pageCount?: number };
  /** Short schema name used in error messages/logs (never the prompt). */
  schemaName: string;
  /** Optional provider-enforced JSON shape; domain validation remains authoritative. */
  outputSchema?: Record<string, unknown>;
  /**
   * Domain validator: receives the RAW provider JSON and either returns a
   * strongly-typed value or throws AiInvalidResponseError. Provider-supplied
   * decision fields (e.g. `passed`) are ignored inside the validator — the
   * Backend is the ONLY authority for PASS/FAIL (spec 5/36).
   */
  validate: (raw: unknown) => T;
  modelOptions?: AiModelOptions;
  /** Internal metering hook. Providers report safe usage before validating domain output. */
  observeUsage?: (usage: AiTokenUsage) => void;
}

export interface AiTokenUsage {
  /** Validated provider model alias observed before output/domain validation. */
  actualModel?: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  /** Subset of billed completion tokens reported by a reasoning model. */
  reasoningTokens?: number;
  /** Output tokens including reasoning when the transport reports how they are billed. */
  billedOutputTokens?: number | null;
}

export interface AiStructuredResult<T> extends AiTokenUsage {
  simulated?: boolean;
  data: T;
  provider: string;
  model: string;
  /** Explicit model identifier returned by the gateway when it is available. */
  reportedModel?: string | null;
  latencyMs: number;
  requestedModel?: string;
  fallbackUsed?: boolean;
  estimatedMicrocredits?: number;
}

export interface AiProvider {
  readonly name: string;
  readonly model: string;
  /** Single attempt: bounded by the provider's own timeout (spec 27). */
  generateStructured<T>(request: AiStructuredRequest<T>, signal?: AbortSignal): Promise<AiStructuredResult<T>>;
}
