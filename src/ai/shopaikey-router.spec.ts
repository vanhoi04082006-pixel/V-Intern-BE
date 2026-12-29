import { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import { BUSINESS_AGENTS } from '../agents/definitions/business-agents';
import type { AiStructuredRequest } from './ai-provider.interface';
import { shopAiKeyRoutes } from './shopaikey-model-registry';
import { ShopAiKeyRouter } from './shopaikey-router';

const actor = '93a2740e-63b4-44ef-9e3f-4322919cf4e4';
const request: AiStructuredRequest<unknown> = {
  task: 'local-test', schemaName: 'Example', systemPrompt: 'test', input: {}, validate: raw => raw,
};

function gateway(options: Record<string, string> = {}) {
  let value: string | undefined;
  const query = jest.fn(async (sql: string, parameters: string[] = []) => {
    if (sql.startsWith('SELECT')) return value ? [{ value }] : [];
    value = parameters[0];
  });
  const db = { transaction: (work: (em: { query: typeof query }) => Promise<unknown>) => work({ query }) } as unknown as DataSource;
  const config = new ConfigService({ SHOPAIKEY_API_KEY: 'fixture-token-never-sent', SHOPAIKEY_BUDGET_MICROCREDITS: '50000', SHOPAIKEY_OUTPUT_TOKEN_CAP: '64', ...options });
  return { router: new ShopAiKeyRouter(config, db), value: () => Number(value ?? 0) };
}

describe('ShopAIKey per-agent routing', () => {
  afterEach(() => jest.restoreAllMocks());

  it('covers all registered business agents and dedicated knowledge, report and document routes', () => {
    const routes = shopAiKeyRoutes();
    expect(Object.keys(routes).sort()).toEqual([...BUSINESS_AGENTS.map(a => a.id), 'knowledge-assistant', 'cv-quality-screening', 'report-suggestions'].sort());
    expect(routes['report-suggestions']).toEqual({ primary: 'interactive', fallback: null });
    expect(() => shopAiKeyRoutes('{"cv-quality-screening":{"primary":"document","fallback":"interactive"}}')).toThrow('Invalid SHOPAIKEY_ROUTE_OVERRIDES');
    expect(() => shopAiKeyRoutes('{"interview-evaluator":{"primary":"fast","fallback":null}}')).toThrow('Invalid SHOPAIKEY_ROUTE_OVERRIDES');
    expect(gateway({ SHOPAIKEY_ROUTE_OVERRIDES: '{"cv-analyst":{"primary":"interactive","fallback":null}}' }).router.policy('cv-analyst', actor))
      .not.toBe(gateway().router.policy('cv-analyst', actor));
  });

  it('selects the explicitly compatible reasoning model and avoids the unsupported generic JSON format', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({
      model: 'gpt-5.4-mini', choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
    }));
    const compatible = gateway({ SHOPAIKEY_ANALYSIS_MODEL: 'gpt-5.4-mini' }).router;
    expect(compatible.policy('interview-evaluator', actor)).not.toBe(gateway().router.policy('interview-evaluator', actor));
    const structured = { ...request, outputSchema: { type: 'object' } };
    const route = compatible.resolve('interview-evaluator', actor, structured, false);
    await expect(route.generateStructured(structured)).resolves.toMatchObject({ data: { ok: true } });
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({ model: 'gpt-5.4-mini', response_format: { type: 'json_schema' } });
    await expect(route.generateStructured(request)).resolves.toMatchObject({ data: { ok: true } });
    const payload = JSON.parse(String(fetch.mock.calls[1][1]?.body));
    expect(payload).not.toHaveProperty('response_format');
    expect(payload.messages[0].content).toContain('Return only the requested JSON object');
  });

  it('routes interview conversation to GPT-5 mini with reasoning parameters and preserves other interactive routes', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      model: 'gpt-5-mini', choices: [{ finish_reason: 'stop', message: { content: '{}' } }],
      usage: { prompt_tokens: 20, completion_tokens: 10 },
    }));
    const { router, value } = gateway();
    const input = { ...request, modelOptions: { temperature: 0.3, maxOutputTokens: 2048 } };
    const result = await router.resolve('interview-conversation', actor, input, true).generateStructured(input);
    expect(result).toMatchObject({ requestedModel: 'gpt-5-mini', model: 'gpt-5-mini', fallbackUsed: false });
    const payload = JSON.parse(String(fetch.mock.calls[0][1]?.body));
    expect(payload).toMatchObject({ model: 'gpt-5-mini', reasoning_effort: 'low', max_completion_tokens: 64 });
    expect(payload).not.toHaveProperty('temperature');
    expect(payload).not.toHaveProperty('max_tokens');
    expect(value()).toBe(75);
    for (const route of ['learning-mentor', 'performance-advisor', 'knowledge-assistant']) {
      expect(router.resolve(route, actor, request, false).model).toBe('gpt-4.1-mini');
    }
    expect(() => shopAiKeyRoutes('{"interview-conversation":{"primary":"interactive","fallback":null}}'))
      .toThrow('Invalid SHOPAIKEY_ROUTE_OVERRIDES');
  });

  it('selects the eligible fallback once, keeps the failed attempt reservation and records actual usage', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ model: 'gpt-4.1-mini', choices: [{ finish_reason: 'stop', message: { content: '{}' } }], usage: { prompt_tokens: 20, completion_tokens: 10 } }));
    const { router, value } = gateway();
    const result = await router.resolve('cv-analyst', actor, request, true).generateStructured(request);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ requestedModel: 'gpt-4.1-nano', model: 'gpt-4.1-mini', fallbackUsed: true, inputTokens: 20, outputTokens: 10 });
    expect(result.estimatedMicrocredits).toBe(value());
    expect(value()).toBeGreaterThan(72);
  });

  it('allows extra gateway time for interview coordination without changing the fast model or CV analysis timeout', async () => {
    jest.useFakeTimers();
    try {
      const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => new Promise((_resolve,reject)=>{
        init?.signal?.addEventListener('abort',()=>reject(init.signal?.reason),{once:true});
      }));
      const { router } = gateway();
      const coordinator=router.resolve('interview-coordinator',actor,request,false).generateStructured(request);
      const coordinatorResult=expect(coordinator).rejects.toMatchObject({code:'AI_PROVIDER_TIMEOUT',timeoutMs:30000});
      await jest.advanceTimersByTimeAsync(15000);expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(15000);await coordinatorResult;
      const analyst=router.resolve('cv-analyst',actor,request,false).generateStructured(request);
      const analystResult=expect(analyst).rejects.toMatchObject({code:'AI_PROVIDER_TIMEOUT',timeoutMs:15000});
      await jest.advanceTimersByTimeAsync(15000);await analystResult;
      expect(fetch.mock.calls.map(([,init])=>JSON.parse(String(init?.body)).model)).toEqual(['gpt-4.1-nano','gpt-4.1-nano']);
    } finally {jest.useRealTimers();}
  });

  it('keeps the GPT-5 interview conversation timeout bounded to the existing reasoning profile', async () => {
    jest.useFakeTimers();
    try {
      const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      }));
      const { router } = gateway();
      const result = router.resolve('interview-conversation', actor, request, true).generateStructured(request);
      const timeout = expect(result).rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT', timeoutMs: 60000 });
      await jest.advanceTimersByTimeAsync(45000);
      expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(15000);
      await timeout;
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally { jest.useRealTimers(); }
  });

  describe.each([
    ['interview-conversation', 'gpt-5-mini'],
    ['interview-evaluator', 'gpt-5-mini'],
  ])('%s model pinning', (route, model) => {
    it.each([503, 200])('does not switch models after an unsuccessful HTTP %i response', async (status) => {
      const fetch = jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(Response.json({}, { status }))
        .mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] }));
      const { router } = gateway();

      await expect(router.resolve(route, actor, request, true).generateStructured(request)).rejects.toThrow();
      expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).model)).toEqual([model]);
    });
  });

  it('blocks actors, routes, unsupported modality and budget before network I/O', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected provider traffic'));
    const { router } = gateway({ SHOPAIKEY_ALLOWED_ACTORS: actor, SHOPAIKEY_ENABLED_ROUTES: 'cv-analyst,cv-quality-screening', SHOPAIKEY_BUDGET_MICROCREDITS: '5' });
    expect(() => router.resolve('cv-analyst', null, request, true)).toThrow();
    expect(() => router.resolve('role-matcher', actor, request, true)).toThrow();
    expect(() => router.resolve('cv-quality-screening', actor, request, true)).toThrow();
    await expect(router.resolve('cv-analyst', actor, request, true).generateStructured(request)).rejects.toMatchObject({ code: 'AI_PROVIDER_BUDGET' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reserves a PDF by its parsed page count rather than embedded font bytes', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      modelVersion: 'gemini-3-flash-preview',
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{}' }] } }],
      usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 50, totalTokenCount: 1050 },
    }));
    const { router, value } = gateway({ SHOPAIKEY_BUDGET_MICROCREDITS: '30000' });
    const pdf = { ...request, document: { mimeType: 'application/pdf' as const, data: Buffer.alloc(32_100), pageCount: 1 } };
    await router.resolve('cv-quality-screening', actor, pdf, false).generateStructured(pdf);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(value()).toBe(4166);
  });

  it('sends PDF only over native Bearer, keeps the output bound and meters reasoning', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      modelVersion: 'gemini-3-flash-preview', candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{}' }] } }],
      usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 3, totalTokenCount: 25 },
    }));
    const { router, value } = gateway();
    const input = { ...request, document: { mimeType: 'application/pdf' as const, data: Buffer.from('synthetic') } };
    const result = await router.resolve('cv-quality-screening', actor, input, true).generateStructured(input);
    expect(result).toMatchObject({ provider: 'shopaikey-gemini', billedOutputTokens: 10, fallbackUsed: false, estimatedMicrocredits: 241 });
    expect(value()).toBe(241);
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe('https://api.shopaikey.com/v1beta/models/gemini-3-flash-preview:generateContent');
    expect(options?.headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer fixture-token-never-sent' });
    expect(options?.redirect).toBe('error');
    expect(JSON.parse(String(options?.body)).generationConfig).toMatchObject({ maxOutputTokens: 64, thinkingConfig: { thinkingLevel: 'low' } });
  });

  it('meters provider usage even when the domain validator rejects the completion', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      model: 'gpt-5-mini', choices: [{ finish_reason: 'stop', message: { content: '{}' } }],
      usage: { prompt_tokens: 10, completion_tokens: 25 },
    }));
    const { router, value } = gateway();
    const observeUsage = jest.fn();
    const input = { ...request, modelOptions: { temperature: 0.2 }, observeUsage, validate: () => { throw new Error('schema rejected'); } };
    await expect(router.resolve('code-reviewer', actor, input, true).generateStructured(input)).rejects.toThrow('schema rejected');
    expect(value()).toBe(158);
    expect(observeUsage).toHaveBeenCalledWith({ inputTokens: 10, outputTokens: 25,actualModel:'gpt-5-mini' });
    const payload = JSON.parse(String(fetch.mock.calls[0][1]?.body));
    expect(payload).toMatchObject({ model: 'gpt-5-mini', max_completion_tokens: 64, reasoning_effort: 'low' });
    expect(payload).not.toHaveProperty('temperature');
    expect(payload).not.toHaveProperty('max_tokens');
  });
});
