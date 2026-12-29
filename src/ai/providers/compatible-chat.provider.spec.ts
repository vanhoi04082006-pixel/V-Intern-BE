import { CompatibleChatProvider } from './compatible-chat.provider';
import type { AiStructuredRequest } from '../ai-provider.interface';

const request: AiStructuredRequest<unknown> = {
  task: 'qualification', schemaName: 'Result', systemPrompt: 'Return a result.', input: { synthetic: true },
  validate: value => value,
};

it('sends a bounded structured request to the selected endpoint and validates the returned data', async () => {
  const send = jest.fn().mockResolvedValue(Response.json({
    choices: [{ finish_reason: 'stop', message: { content: '{"completed":true}' } }],
    usage: { prompt_tokens: 6, completion_tokens: 3 },
  }));
  const endpoint = 'https://api.openai.com/v1/chat/completions';
  const adapter = new CompatibleChatProvider('openai', 'gpt-test', 'synthetic-key', endpoint, send);
  const result = await adapter.generateStructured(request);
  expect(result).toMatchObject({ data: { completed: true }, provider: 'openai', model: 'gpt-test', inputTokens: 6, outputTokens: 3 });
  expect(send).toHaveBeenCalledWith(endpoint, expect.objectContaining({
    method: 'POST', headers: expect.objectContaining({ Authorization: 'Bearer synthetic-key' }),
  }));
  const body = JSON.parse(send.mock.calls[0][1].body);
  expect(body.response_format).toEqual({ type: 'json_object' });
  expect(result).not.toHaveProperty('apiKey');
});

it('rejects a PDF on a text-only custom gateway before dispatch', async () => {
  const send = jest.fn();
  const adapter = new CompatibleChatProvider('compatible', 'model-test', 'synthetic-key', 'https://example.invalid/v1/chat/completions', send);
  await expect(adapter.generateStructured({ ...request, document: {
    mimeType: 'application/pdf', data: Buffer.from('%PDF fixture'),
  } })).rejects.toThrow('structured text tasks only');
  expect(send).not.toHaveBeenCalled();
});
