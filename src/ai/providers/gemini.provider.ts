import {
  AiFetchLike,
  AiProvider,
  AiStructuredRequest,
  AiStructuredResult,
} from '../ai-provider.interface';
import { AiInvalidResponseError, AiProviderError, AiProviderTimeoutError } from '../ai-errors';
import { boundedHttp,boundedRequestBody } from '../transport/bounded-http';

/**
 * REAL AI provider adapter (Phase 4, spec 23/26/27/28) — Google Gemini.
 *
 * Selected because the preserved V-Intern prototype established no real
 * provider (its recruitment flow was mock-only), so Phase 4 implements a
 * standard, widely-documented provider configured purely through env:
 *
 *   AI_PROVIDER=gemini
 *   AI_API_KEY=...   (server-only, NEVER returned by any API or log)
 *   AI_MODEL=gemini-2.0-flash   (or any supported model id)
 *
 * Design points:
 * - responseMimeType:'application/json' asks Gemini for pure JSON output.
 * - Each attempt is bounded by AbortController (spec 27 — no hanging).
 * - HTTP 429/5xx and network failures are retryable; 401/403/400 are not.
 * - The raw provider error body is NEVER surfaced — only status classes.
 * - `fetchImpl` is injectable: unit tests mock the HTTP layer fully
 *   (spec 61 — no real provider is ever contacted by tests).
 */

const DEFAULT_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';

export interface GeminiProviderOptions {
  apiKey: string;
  model: string;
  timeoutMs: number;
  fetchImpl?: AiFetchLike;
  endpoint?: string;
  /** A closed transport choice, so the gateway key is sent only to the documented host. */
  shopAiKey?: boolean;
}

interface GeminiEnvelope {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    finishReason?: string;
  }>;
  modelVersion?: unknown;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
  error?: { message?: string };
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || /abort/i.test(err.message));
}

/** Node 18+/22 global fetch already matches the AiFetchLike shape. */
const defaultFetch: AiFetchLike = async (url, init) => {
  const res = await fetch(url, { ...init, redirect: 'error' });
  return res;
};

export class GeminiProvider implements AiProvider {
  readonly name: 'gemini' | 'shopaikey-gemini';
  readonly model: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: AiFetchLike;
  private readonly endpoint: string;
  private readonly shopAiKey: boolean;

  constructor(options: GeminiProviderOptions) {
    if (!options.apiKey) {
      throw new Error('GeminiProvider requires an API key (AI_API_KEY).');
    }
    if (!options.model) {
      throw new Error('GeminiProvider requires a model id (AI_MODEL).');
    }
    this.shopAiKey = options.shopAiKey === true;
    this.name = this.shopAiKey ? 'shopaikey-gemini' : 'gemini';
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.timeoutMs = options.timeoutMs;
    this.fetchImpl = options.fetchImpl ?? defaultFetch;
    this.endpoint = this.shopAiKey ? 'https://api.shopaikey.com/v1beta/models' : options.endpoint ?? DEFAULT_ENDPOINT;
  }

  withRuntimeOptions(options: { model: string; timeoutMs: number }): GeminiProvider {
    return new GeminiProvider({ apiKey: this.apiKey, model: options.model, timeoutMs: options.timeoutMs, fetchImpl: this.fetchImpl, endpoint: this.endpoint, shopAiKey: this.shopAiKey });
  }

  async generateStructured<T>(request: AiStructuredRequest<T>, parent?: AbortSignal): Promise<AiStructuredResult<T>> {
    parent?.throwIfAborted();
    await request.beforeDispatch?.();
    parent?.throwIfAborted();
    const startedAt = Date.now();

    // AbortController bounds EVERY attempt (spec 27). The signal is passed
    // through the injected transport so mocked tests exercise the same path.
    let response: { status: number; ok: boolean; text: string };
    let body: string;
    try {
      response = await boundedHttp(this.fetchImpl,
        `${this.endpoint}/${encodeURIComponent(this.model)}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(this.shopAiKey ? { Authorization: `Bearer ${this.apiKey}` } : { 'x-goog-api-key': this.apiKey }) },
          body: boundedRequestBody({
            // System rubric/instructions live in systemInstruction (spec 31) —
            // strictly separated from the untrusted candidate content below.
            systemInstruction: { parts: [{ text: request.systemPrompt }] },
            contents: [{ role: 'user', parts: [
              { text: JSON.stringify(request.input) },
              ...(request.document ? [{ inlineData: { mimeType: request.document.mimeType, data: request.document.data.toString('base64') } }] : []),
            ] }],
            generationConfig: {
              responseMimeType: 'application/json',
              ...(request.outputSchema ? { responseJsonSchema: request.outputSchema } : {}),
              temperature: request.modelOptions?.temperature ?? 0.2,
              maxOutputTokens: request.modelOptions?.maxOutputTokens ?? 4096,
              // Gemini 3 uses thinkingLevel; older model families reject it.
              ...(/^gemini-3(?:[.-]|$)/.test(this.model) && request.modelOptions?.thinkingLevel
                ? { thinkingConfig: { thinkingLevel: request.modelOptions.thinkingLevel } }
                : {}),
            },
          }),
        },
        this.timeoutMs,parent,
      );
      // fetch resolves at headers. Keep the deadline active until the body is
      // consumed too; a stalled successful response must not hang generation.
      body = response.text;
    } catch (err) {
      parent?.throwIfAborted();
      if(err instanceof AiInvalidResponseError||err instanceof AiProviderError||err instanceof AiProviderTimeoutError)throw err;
      if (isAbortError(err)) throw new AiProviderTimeoutError(this.timeoutMs);
      // Network-layer failure (DNS, socket, TLS) — transient by definition.
      throw new AiProviderError('network', 'AI provider network failure.', { retryable: true });
    }

    if (!response.ok) {
      const status = response.status;
      if (status === 401 || status === 403) {
        // Invalid credentials — NEVER retried (spec 28), body never leaked.
        throw new AiProviderError('auth', `AI provider rejected credentials (HTTP ${status}).`, {
          status,
          retryable: false,
        });
      }
      if (status === 429) {
        throw new AiProviderError('rate_limited', 'AI provider rate limit hit (HTTP 429).', {
          status,
          retryable: true,
        });
      }
      if (status >= 500) {
        throw new AiProviderError('server', `AI provider server error (HTTP ${status}).`, {
          status,
          retryable: true,
        });
      }
      throw new AiProviderError('request', `AI provider rejected the request (HTTP ${status}).`, {
        status,
        retryable: false,
      });
    }

    let envelope: GeminiEnvelope;
    try {
      envelope = JSON.parse(body) as GeminiEnvelope;
    } catch {
      throw new AiProviderError('server', 'AI provider returned a non-JSON envelope.', {
        retryable: false,
      });
    }

    const usage = envelope.usageMetadata;
    const safeToken=(value:unknown):number|null=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=2147483647?value:null;
    const total = safeToken(usage?.totalTokenCount);
    const input = safeToken(usage?.promptTokenCount);
    const version = envelope.modelVersion;
    const reportedModel = typeof version === 'string' && /^gemini-[a-z0-9.-]{1,100}$/.test(version) && !version.includes(this.apiKey) ? version : null;
    const tokens = {
      inputTokens: input ?? null,
      outputTokens: safeToken(usage?.candidatesTokenCount),
      ...(reportedModel&&{actualModel:reportedModel}),
      ...((this.shopAiKey||total!==null)&&{billedOutputTokens:total!==null&&input!==null&&total>=input?total-input:null}),
    };
    request.observeUsage?.(tokens);
    const candidate = envelope.candidates?.[0];
    if (candidate?.finishReason && candidate.finishReason !== 'STOP') {
      throw new AiInvalidResponseError(candidate.finishReason === 'MAX_TOKENS'
        ? 'GEMINI_COMPLETION_TOKEN_LIMIT'
        : 'GEMINI_COMPLETION_STOPPED');
    }
    const text = candidate?.content?.parts?.filter(p => p.thought !== true).map((p) => p.text ?? '').join('') ?? '';
    if (!text.trim()) {
      throw new AiInvalidResponseError('GEMINI_COMPLETION_EMPTY');
    }

    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new AiInvalidResponseError('GEMINI_COMPLETION_INVALID_JSON');
    }

    // Domain validator (request.validate) decides usability — the adapter
    // itself knows nothing about recruitment scoring semantics.
    const data = request.validate(raw);

    return {
      data,
      provider: this.name,
      model: reportedModel ?? this.model,
      reportedModel,
      latencyMs: Date.now() - startedAt,
      ...tokens,
    };
  }
}
