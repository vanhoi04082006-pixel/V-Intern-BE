import type { AiProvider, AiStructuredRequest, AiStructuredResult } from '../ai-provider.interface';
import { AiInvalidResponseError, AiProviderError, AiProviderTimeoutError } from '../ai-errors';
import { boundedHttp,boundedRequestBody } from '../transport/bounded-http';

const apiBase = 'https://api.shopaikey.com/v1';
const modelId = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;

function safeModel(value: unknown): value is string {
  return typeof value === 'string' && modelId.test(value) && !/^sk-/i.test(value);
}

function httpError(status: number): AiProviderError {
  if (status === 401 || status === 403) return new AiProviderError('auth', `ShopAIKey rejected authentication (HTTP ${status}).`, { status, retryable: false });
  if (status === 429) return new AiProviderError('rate_limited', 'ShopAIKey rate limited the request.', { status, retryable: true });
  if (status >= 500) return new AiProviderError('server', `ShopAIKey is unavailable (HTTP ${status}).`, { status, retryable: true });
  return new AiProviderError('request', `ShopAIKey rejected the request (HTTP ${status}).`, { status, retryable: false });
}


interface ChatEnvelope {
  model?: unknown;
  choices?: Array<{ finish_reason?: string; message?: { content?: unknown } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } };
}

function tokenCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function validateConnection(apiKey: string, timeoutMs: number) {
  if (!apiKey.trim() || /\s/.test(apiKey)) throw new Error('SHOPAIKEY_API_KEY is missing or invalid.');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw new Error('Invalid ShopAIKey timeout.');
}

async function shopRequest(apiKey: string, timeoutMs: number, transport: typeof fetch, path: '/models' | '/chat/completions', body?: object, signal?: AbortSignal): Promise<unknown> {
  signal?.throwIfAborted();
  try {
    const fetcher:import('../ai-provider.interface').AiFetchLike=(url,init)=>transport(url,{...init,method:body?'POST':'GET',body:body?init.body:undefined,redirect:'error'});
    const response = await boundedHttp(fetcher,apiBase + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${apiKey}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? boundedRequestBody(body) : '',
    },timeoutMs,signal);
    if (!response.ok) {
      throw httpError(response.status);
    }
    try{return JSON.parse(response.text) as unknown;}catch{throw new AiInvalidResponseError('malformed ShopAIKey JSON');}
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof AiProviderTimeoutError) throw error;
    if (error instanceof AiProviderError || error instanceof AiInvalidResponseError) throw error;
    throw new AiProviderError('network', 'ShopAIKey transport failure.', { retryable: true });
  }
}

export async function listShopAiKeyModels(apiKey: string, timeoutMs: number, transport = fetch) {
  validateConnection(apiKey, timeoutMs);
  const result = await shopRequest(apiKey, timeoutMs, transport, '/models') as { data?: Array<{ id?: unknown; owned_by?: unknown }> } | null;
  if (!Array.isArray(result?.data)) throw new AiInvalidResponseError('ShopAIKey model list is missing');
  const models = new Map<string, string | null>();
  for (const entry of result.data) {
    if (!safeModel(entry?.id) || entry.id.includes(apiKey)) throw new AiInvalidResponseError('ShopAIKey returned an invalid model ID');
    models.set(entry.id, safeModel(entry.owned_by) && !entry.owned_by.includes(apiKey) ? entry.owned_by : null);
  }
  return [...models].sort(([a], [b]) => a.localeCompare(b)).map(([id, owner]) => ({ id, owner }));
}

/** Text adapter for the documented Chat Completions API. Each call is one bounded HTTP attempt. */
export class ShopAiKeyProvider implements AiProvider {
  readonly name = 'shopaikey';

  constructor(
    private readonly apiKey: string,
    readonly model: string,
    private readonly timeoutMs: number,
    private readonly transport: typeof fetch = fetch,
    private readonly reasoningEffort?: 'low',
  ) {
    validateConnection(apiKey, timeoutMs);
    if (!safeModel(model) || model.includes(apiKey)) throw new Error('Invalid ShopAIKey model ID.');
  }

  async generateStructured<T>(request: AiStructuredRequest<T>, signal?: AbortSignal): Promise<AiStructuredResult<T>> {
    if (request.document) throw new AiProviderError('request', 'This ShopAIKey adapter requires text input.', { retryable: false });
    signal?.throwIfAborted();
    await request.beforeDispatch?.();
    signal?.throwIfAborted();
    const startedAt = Date.now();
    const schema = request.outputSchema;
    const requiresPromptJson = this.model === 'gpt-5.4-mini' && !schema;
    const response = await shopRequest(this.apiKey, this.timeoutMs, this.transport, '/chat/completions', {
      model: this.model,
      messages: [{ role: 'system', content: requiresPromptJson
        ? request.systemPrompt + '\nReturn only the requested JSON object. No markdown or surrounding text.'
        : request.systemPrompt }, { role: 'user', content: JSON.stringify(request.input) }],
      ...(this.reasoningEffort ? {
        max_completion_tokens: request.modelOptions?.maxOutputTokens ?? 4096,
        reasoning_effort: this.reasoningEffort,
      } : {
        max_tokens: request.modelOptions?.maxOutputTokens ?? 4096,
        ...(request.modelOptions?.temperature !== undefined && { temperature: request.modelOptions.temperature }),
      }),
      ...(schema ? { response_format: { type: 'json_schema', json_schema: { name: request.schemaName.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64), schema } } }
        : !requiresPromptJson ? { response_format: { type: 'json_object' } } : {}),
      stream: false,
    }, signal) as ChatEnvelope | null;
    const reasoning = tokenCount(response?.usage?.completion_tokens_details?.reasoning_tokens);
    const reportedModel = safeModel(response?.model) && !response.model.includes(this.apiKey) ? response.model : null;
    const tokens = {
      inputTokens: tokenCount(response?.usage?.prompt_tokens),
      outputTokens: tokenCount(response?.usage?.completion_tokens),
      ...(reasoning !== null && { reasoningTokens: reasoning }),
      ...(reportedModel&&{actualModel:reportedModel}),
    };
    request.observeUsage?.(tokens);
    const choice = response?.choices?.[0];
    if (choice?.finish_reason === 'length') throw new AiInvalidResponseError('SHOPAIKEY_COMPLETION_TOKEN_LIMIT');
    if (choice?.finish_reason !== 'stop' || typeof choice.message?.content !== 'string') throw new AiInvalidResponseError('SHOPAIKEY_COMPLETION_STOPPED');
    let parsed: unknown;
    try { parsed = JSON.parse(choice.message.content) as unknown; }
    catch { throw new AiInvalidResponseError('SHOPAIKEY_COMPLETION_INVALID_JSON'); }
    return {
      data: request.validate(parsed), provider: this.name,
      model: reportedModel ?? this.model, reportedModel,
      latencyMs: Date.now() - startedAt, ...tokens,
    };
  }
}
