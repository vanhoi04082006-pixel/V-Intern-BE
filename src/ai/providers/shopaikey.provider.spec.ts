import type { AiStructuredRequest } from '../ai-provider.interface';
import { listShopAiKeyModels, ShopAiKeyProvider } from './shopaikey.provider';

const key = 'fixture-token-for-test';
const model = 'example/text-model';
const request: AiStructuredRequest<unknown> = {
  task: 'fixture', systemPrompt: 'Return JSON', input: {}, schemaName: 'Fixture',
  outputSchema: { type: 'object' }, validate: data => data, modelOptions: { maxOutputTokens: 64 },
};

function mockFetch(body: unknown, status = 200) {
  return jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>(async () => Response.json(body, { status }));
}

describe('ShopAIKey account discovery and isolated text adapter', () => {
  it('rejects non-JSON Content-Type and a declared length that exceeds the success limit', async () => {
    for (const headers of [
      { 'Content-Type': 'text/plain' },
      { 'Content-Type': 'application/json', 'Content-Length': String(512 * 1024 + 1) },
    ] as Array<Record<string,string>>) {
      const transport = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>(async () => new Response('{"data":[]}', { headers }));
      await expect(listShopAiKeyModels(key, 1000, transport)).rejects.toMatchObject({ code: 'AI_INVALID_RESPONSE' });
      expect(transport).toHaveBeenCalledTimes(1);
    }
  });

  it('rejects a request above the serialized payload cap before dispatch', async () => {
    const transport = mockFetch({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] });
    const provider = new ShopAiKeyProvider(key, model, 1000, transport);
    await expect(provider.generateStructured({ ...request, input: { data: 'x'.repeat(16 * 1024 * 1024) } })).rejects.toMatchObject({ kind: 'request', retryable: false });
    expect(transport).not.toHaveBeenCalled();
  });

  it('rejects a truncated streamed envelope when Content-Length is larger than actual bytes', async () => {
    const transport = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>(async () => new Response('{"data":[]}', { headers: { 'Content-Type': 'application/json', 'Content-Length': '500' } }));
    await expect(listShopAiKeyModels(key, 1000, transport)).rejects.toMatchObject({ code: 'AI_INVALID_RESPONSE', reason: 'AI_HTTP_CONTENT_LENGTH_MISMATCH' });
  });

  it('bounds body reads even if the body ignores the fetch signal and releases its reader', async () => {
    const cancel = jest.fn();
    const response = new Response(new ReadableStream<Uint8Array>({ cancel }), { headers: { 'Content-Type': 'application/json' } });
    const transport = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>(async () => response);
    const result = listShopAiKeyModels(key, 20, transport);
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    try {
      await expect(Promise.race([result, new Promise((_resolve, reject) => { watchdog = setTimeout(() => reject(new Error('unbounded body')), 150); })])).rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT' });
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(response.body?.locked).toBe(false);
    } finally { clearTimeout(watchdog); }
  });
  it('uses the authenticated catalog and emits only sanitized model IDs and owners', async () => {
    const transport = mockFetch({ data: [{ id: model, owned_by: 'gateway', details: key }, { id: model, owned_by: 'gateway' }] });
    await expect(listShopAiKeyModels(key, 1000, transport)).resolves.toEqual([{ id: model, owner: 'gateway' }]);
    expect(transport).toHaveBeenCalledWith('https://api.shopaikey.com/v1/models', expect.objectContaining({ method: 'GET', redirect: 'error', headers: { Authorization: `Bearer ${key}` } }));
  });

  it('sends a bounded schema request and returns validated output and usage', async () => {
    const transport = mockFetch({ model, choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }], usage: { prompt_tokens: 7, completion_tokens: 4 } });
    const provider = new ShopAiKeyProvider(key, model, 1000, transport);
    await expect(provider.generateStructured(request)).resolves.toMatchObject({ data: { ok: true }, provider: 'shopaikey', model, inputTokens: 7, outputTokens: 4 });
    const [url, init] = transport.mock.calls[0];
    expect(url).toBe('https://api.shopaikey.com/v1/chat/completions');
    expect(JSON.parse(String(init?.body))).toMatchObject({ model, max_tokens: 64, response_format: { type: 'json_schema' }, stream: false });
    expect(init?.body).not.toContain(key);
  });

  it('rejects PDF before sending any data and omits raw rate-limit errors', async () => {
    const transport = mockFetch({ message: key }, 429);
    const provider = new ShopAiKeyProvider(key, model, 1000, transport);
    await expect(provider.generateStructured({ ...request, document: { mimeType: 'application/pdf', data: Buffer.from('synthetic') } })).rejects.toMatchObject({ kind: 'request', retryable: false });
    expect(transport).not.toHaveBeenCalled();
    await expect(provider.generateStructured(request)).rejects.toMatchObject({ kind: 'rate_limited', message: 'ShopAIKey rate limited the request.', retryable: true });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('enforces the timeout while consuming the response and rejects truncated completions', async () => {
    const transport = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>(async (_url, init) => new Response(new ReadableStream({
      start(controller) {
        const signal = init?.signal;
        if (signal?.aborted) controller.error(signal.reason);
        else signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
      },
    }), {headers:{'Content-Type':'application/json'}}));
    const keepAlive = setTimeout(() => undefined, 1000);
    try {
      await expect(new ShopAiKeyProvider(key, model, 25, transport).generateStructured(request)).rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT' });
    } finally { clearTimeout(keepAlive); }
    const truncated = mockFetch({ choices: [{ finish_reason: 'length', message: { content: '{}' } }] });
    await expect(new ShopAiKeyProvider(key, model, 1000, truncated).generateStructured(request)).rejects.toMatchObject({ code: 'AI_INVALID_RESPONSE', reason: 'SHOPAIKEY_COMPLETION_TOKEN_LIMIT' });
  });

  it('captures billed and reasoning tokens before rejecting a truncated reasoning completion', async () => {
    const transport = mockFetch({
      choices: [{ finish_reason: 'length', message: { content: 'partial' } }],
      usage: { prompt_tokens: 120, completion_tokens: 1600, completion_tokens_details: { reasoning_tokens: 1280 } },
    });
    const observeUsage = jest.fn();
    const provider = new ShopAiKeyProvider(key, model, 1000, transport, 'low');
    await expect(provider.generateStructured({ ...request, observeUsage })).rejects.toMatchObject({ reason: 'SHOPAIKEY_COMPLETION_TOKEN_LIMIT' });
    expect(observeUsage).toHaveBeenCalledWith({ inputTokens: 120, outputTokens: 1600, reasoningTokens: 1280 });
  });
});
