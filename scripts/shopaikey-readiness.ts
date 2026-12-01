import { AiProviderError, aiErrorCode } from '../src/ai/ai-errors';
import { listShopAiKeyModels, ShopAiKeyProvider } from '../src/ai/providers/shopaikey.provider';
import { campaignErrorCode } from '../src/ai/evaluation/synthetic-campaign';
import { openSyntheticCampaign } from './synthetic-campaign-cli';

async function main() {
  const [mode, model, ...extra] = process.argv.slice(2);
  if (extra.length || !((mode === '--discover' && !model) || (mode === '--smoke' && model))) {
    throw new Error('INVALID_USAGE');
  }
  const key = process.env.SHOPAIKEY_API_KEY?.trim();
  if (!key) throw new Error('MISSING_LOCAL_KEY');
  const session = mode === '--smoke' ? await openSyntheticCampaign({ scope: 'readiness', models: [model],
    cases: ['synthetic-readiness'], maximumOutputTokens: 64 }) : undefined;
  try {
  const started = Date.now();
  const catalog = await listShopAiKeyModels(key, 15000);
  const discoveryLatencyMs = Date.now() - started;
  if (mode === '--discover') {
    process.stdout.write(JSON.stringify({ provider: 'shopaikey', scope: 'catalog advertised to this credential', models: catalog, count: catalog.length, discoveryLatencyMs }) + '\n');
    return;
  }
  if (!catalog.some(entry => entry.id === model)) throw new Error('MODEL_NOT_IN_ACCOUNT_CATALOG');

  const provider = new ShopAiKeyProvider(key, model, 15000);
  const result = await session!.campaign.generate('synthetic-readiness', provider, {
    task: 'synthetic-readiness',
    systemPrompt: 'Return exactly one JSON object containing the given word in the field reply.',
    input: { word: 'V-Intern' },
    schemaName: 'ReadinessReply',
    outputSchema: { type: 'object', properties: { reply: { type: 'string' } }, required: ['reply'], additionalProperties: false },
    modelOptions: { maxOutputTokens: 64 },
    validate(raw) {
      if (!raw || typeof raw !== 'object' || Object.keys(raw).length !== 1 || !('reply' in raw) || raw.reply !== 'V-Intern') {
        throw new Error('SMOKE_ASSERTION_FAILED');
      }
      return true;
    },
  });
  process.stdout.write(JSON.stringify({
    provider: result.provider, requestedModel: model, reportedModel: result.reportedModel ?? null, schemaPassed: result.data,
    catalogCount: catalog.length, discoveryLatencyMs, completionLatencyMs: result.latencyMs,
    inputTokens: result.inputTokens, outputTokens: result.outputTokens, generationRequests: 1,
    budget: 'shared SQL estimated admission; not a hard provider billing cap',
  }) + '\n');
  } finally { await session?.close(); }
}

void main().catch((error: unknown) => {
  const safe = ['INVALID_USAGE', 'MISSING_LOCAL_KEY', 'MODEL_NOT_IN_ACCOUNT_CATALOG', 'SMOKE_ASSERTION_FAILED'];
  const code = campaignErrorCode(error) ?? (error instanceof Error && safe.includes(error.message) ? error.message : aiErrorCode(error));
  console.error(JSON.stringify({ code, ...(error instanceof AiProviderError && error.status ? { status: error.status } : {}) }));
  process.exitCode = 1;
});
