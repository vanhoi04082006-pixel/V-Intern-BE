import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { openSyntheticCampaign } from '../scripts/synthetic-campaign-cli';
import type { AiProvider, AiStructuredRequest, AiStructuredResult } from '../src/ai/ai-provider.interface';

describe('synthetic campaign CLI SQL contract without external providers', () => {
  let db: DataSource;
  beforeAll(async () => {
    const database = process.env.E2E_DB_NAME ?? '';
    if (!/^VIntern_E2E_CI_\d+_\d+$/.test(database) || process.env.DB_HOST !== '127.0.0.1' || source.options.type !== 'mssql') {
      throw new Error('Disposable SQL fixture required.');
    }
    db = new DataSource({ ...source.options, database, synchronize: false, logging: false });
    await db.initialize(); await db.runMigrations({ transaction: 'all' });
  }, 120000);
  afterAll(async () => { if (db?.isInitialized) await db.destroy(); });

  it('claims a campaign once, meters every case into one SQL root and rejects restart', async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'test',
      AI_SYNTHETIC_CAMPAIGN_APPROVED: 'true', AI_SYNTHETIC_CAMPAIGN_SCOPE: 'readiness',
      AI_SYNTHETIC_CAMPAIGN_ID: randomUUID(), AI_SYNTHETIC_CAMPAIGN_ACTOR_ID: randomUUID(),
      AI_EXECUTION_MODE: 'enforce', AI_EXECUTION_CUTOVER_ACK: 'true',
      AI_EXECUTION_MAX_COST_MICROS: '1000', AI_EXECUTION_ACTOR_QUOTA_MICROS: '1000', AI_EXECUTION_ENV_QUOTA_MICROS: '1000',
      AI_EXECUTION_MAX_TOTAL_TOKENS: '16000', AI_EXECUTION_DEADLINE_MS: '30000',
      AI_EXECUTION_RATE_CARD_JSON: JSON.stringify({ version: 'synthetic-v1', unit: 'gateway_microcredit', rates: {
        'shopaikey:fixture': { inputMicrosPerMillion: '100', outputMicrosPerMillion: '100' },
      } }),
    };
    const plan = { scope: 'readiness' as const, models: ['fixture'], cases: ['first', 'second'], maximumOutputTokens: 64 };
    const session = await openSyntheticCampaign(plan, env);
    const generated = jest.fn(async <T>(request: AiStructuredRequest<T>) => ({
      data: request.validate({ reply: 'synthetic' }), provider: 'shopaikey', model: 'fixture',
      reportedModel: 'fixture', inputTokens: 5, outputTokens: 2, latencyMs: 1,
    }));
    const provider: AiProvider = { name: 'shopaikey', model: 'fixture',
      generateStructured: <T>(request: AiStructuredRequest<T>) => generated(request) as Promise<AiStructuredResult<T>> };
    try {
      await expect(openSyntheticCampaign(plan, env)).rejects.toMatchObject({ code: 'SYNTHETIC_CAMPAIGN_ALREADY_STARTED' });
      for (const task of plan.cases) {
        await session.campaign.generate(task, provider, { task, systemPrompt: 'Synthetic only.', input: {},
          schemaName: 'Synthetic', modelOptions: { maxOutputTokens: 64 }, validate: () => true });
      }
      const attempts: Array<{ executionId: string; status: string }> = await db.query(
        'SELECT executionId,status FROM ai_execution_attempts WHERE executionId=@0', [env.AI_SYNTHETIC_CAMPAIGN_ID]);
      expect(attempts).toHaveLength(2);
      expect(attempts.every((row) => row.executionId.toLowerCase() === env.AI_SYNTHETIC_CAMPAIGN_ID!.toLowerCase() && row.status === 'settled')).toBe(true);
      expect(generated).toHaveBeenCalledTimes(2);
    } finally { await session.close(); }
    expect((await db.query('SELECT status FROM ai_executions WHERE id=@0',[env.AI_SYNTHETIC_CAMPAIGN_ID]))[0].status).toBe('committed');
    await expect(openSyntheticCampaign(plan, env)).rejects.toMatchObject({ code: 'SYNTHETIC_CAMPAIGN_ALREADY_STARTED' });
  });
});
