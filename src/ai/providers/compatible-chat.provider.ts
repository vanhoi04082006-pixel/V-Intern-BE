import type { AiFetchLike, AiProvider, AiStructuredRequest, AiStructuredResult } from '../ai-provider.interface';
import { AiInvalidResponseError, AiProviderError, AiProviderTimeoutError } from '../ai-errors';
import { boundedHttp, boundedRequestBody } from '../transport/bounded-http';

const tokenCount = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const publicHttps: AiFetchLike = (url, init) => fetch(url, { ...init, redirect: 'error' });

export class CompatibleChatProvider implements AiProvider {
  constructor(
    readonly name: 'openai' | 'compatible',
    readonly model: string,
    private readonly apiKey: string,
    private readonly endpoint: string,
    private readonly transport: AiFetchLike = publicHttps,
  ) {}

  async generateStructured<T>(request: AiStructuredRequest<T>, signal?: AbortSignal): Promise<AiStructuredResult<T>> {
    if (request.document && this.name === 'compatible') throw new AiProviderError('request', 'This connection accepts structured text tasks only.', { retryable: false });
    if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new AiProviderError('request', 'TLS verification is required.', { retryable: false });
    signal?.throwIfAborted();
    await request.beforeDispatch?.();
    const started = Date.now();
    const input = JSON.stringify(request.input);
    const content = request.document ? [
      { type: 'text', text: input },
      { type: 'file', file: { filename: 'document.pdf',
        file_data: `data:${request.document.mimeType};base64,${request.document.data.toString('base64')}` } },
    ] : input;
    const result = await boundedHttp(this.transport, this.endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: boundedRequestBody({
        model: this.model,
        messages: [
          { role: 'system', content: request.systemPrompt + '\nReturn a single JSON object.' },
          { role: 'user', content },
        ],
        ...(this.name === 'openai' ? { max_completion_tokens: request.modelOptions?.maxOutputTokens ?? 4096 }
          : { max_tokens: request.modelOptions?.maxOutputTokens ?? 4096 }),
        response_format: { type: 'json_object' }, stream: false,
      }),
    }, 60_000, signal).catch((error: unknown) => {
      signal?.throwIfAborted();
      if (error instanceof AiProviderError || error instanceof AiInvalidResponseError || error instanceof AiProviderTimeoutError) throw error;
      throw new AiProviderError('network', 'Connection to the configured AI service failed.', { retryable: true });
    });
    if (!result.ok) {
      const status = result.status;
      const kind = status === 401 || status === 403 ? 'auth' : status === 429 ? 'rate_limited' : status >= 500 ? 'server' : 'request';
      throw new AiProviderError(kind, `AI service rejected the request (HTTP ${status}).`, { status, retryable: status === 429 || status >= 500 });
    }
    let envelope: { choices?: { finish_reason?: string; message?: { content?: unknown } }[]; usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } };
    try { envelope = JSON.parse(result.text) ?? {}; }
    catch { throw new AiInvalidResponseError('Invalid AI response envelope.'); }
    const usage = { inputTokens: tokenCount(envelope.usage?.prompt_tokens), outputTokens: tokenCount(envelope.usage?.completion_tokens) };
    request.observeUsage?.(usage);
    const choice = Array.isArray(envelope.choices) ? envelope.choices[0] : undefined;
    if (choice?.finish_reason !== 'stop' || typeof choice.message?.content !== 'string') throw new AiInvalidResponseError('The AI response did not complete.');
    let output: unknown;
    try { output = JSON.parse(choice.message.content); }
    catch { throw new AiInvalidResponseError('Invalid structured AI output.'); }
    return { data: request.validate(output), provider: this.name, model: this.model, latencyMs: Date.now() - started, ...usage };
  }
}
