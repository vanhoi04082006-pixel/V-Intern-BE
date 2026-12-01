import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AiExecutionService } from '../execution/ai-execution.service';
import type { AiLedgerPort, AttemptReservation } from '../execution/execution-contracts';
import type { AiProvider, AiStructuredRequest, AiStructuredResult } from '../ai-provider.interface';
import { AiInvalidResponseError } from '../ai-errors';
import { SyntheticCampaign, SyntheticCampaignError, type SyntheticCampaignPlan } from './synthetic-campaign';
import { campaignConfiguration } from '../../../scripts/synthetic-campaign-cli';

const plan: SyntheticCampaignPlan = { scope: 'readiness', models: ['fixture'], cases: ['first', 'second'], maximumOutputTokens: 64 };
const card = JSON.stringify({ version: 'synthetic-v1', unit: 'gateway_microcredit', rates: {
  'shopaikey:fixture': { inputMicrosPerMillion: '100', outputMicrosPerMillion: '100' },
} });
function environment(): NodeJS.ProcessEnv {
  return { NODE_ENV: 'test', AI_SYNTHETIC_CAMPAIGN_APPROVED: 'true', AI_SYNTHETIC_CAMPAIGN_SCOPE: 'readiness',
    AI_SYNTHETIC_CAMPAIGN_ID: randomUUID(), AI_SYNTHETIC_CAMPAIGN_ACTOR_ID: randomUUID(),
    DB_HOST: '127.0.0.1', DB_NAME: 'VIntern_E2E_CI_20261130_99', E2E_DB_NAME: 'VIntern_E2E_CI_20261130_99',
    DB_USERNAME: 'synthetic_qualification', DB_PASSWORD: 'Synthetic-fixture-only',
    AI_EXECUTION_MODE: 'enforce', AI_EXECUTION_CUTOVER_ACK: 'true', AI_EXECUTION_RATE_CARD_JSON: card,
    AI_EXECUTION_MAX_COST_MICROS: '1000', AI_EXECUTION_ACTOR_QUOTA_MICROS: '1000', AI_EXECUTION_ENV_QUOTA_MICROS: '1000',
    AI_EXECUTION_MAX_TOTAL_TOKENS: '16000', AI_EXECUTION_DEADLINE_MS: '30000' };
}
function harness() {
  const options = campaignConfiguration(environment(), plan);
  const ledger: jest.Mocked<AiLedgerPort> = {
    open: jest.fn<ReturnType<AiLedgerPort['open']>, Parameters<AiLedgerPort['open']>>(async () => undefined),
    assertActive: jest.fn<ReturnType<AiLedgerPort['assertActive']>, Parameters<AiLedgerPort['assertActive']>>(async () => undefined),
    reserve: jest.fn<ReturnType<AiLedgerPort['reserve']>, Parameters<AiLedgerPort['reserve']>>(async (root, _descriptor, quote): Promise<AttemptReservation> => ({
      attemptId: randomUUID(), reservationId: randomUUID(), executionId: root.executionId, generation: root.leaseGeneration, quote,
    })),
    dispatch: jest.fn<ReturnType<AiLedgerPort['dispatch']>, Parameters<AiLedgerPort['dispatch']>>(async () => undefined),
    release: jest.fn<ReturnType<AiLedgerPort['release']>, Parameters<AiLedgerPort['release']>>(async () => undefined),
    settle: jest.fn<ReturnType<AiLedgerPort['settle']>, Parameters<AiLedgerPort['settle']>>(async () => undefined),
    unknown: jest.fn<ReturnType<AiLedgerPort['unknown']>, Parameters<AiLedgerPort['unknown']>>(async () => undefined),
  };
  const execution = new AiExecutionService(options.config, ledger);
  const generate = jest.fn(async (request: AiStructuredRequest<unknown>): Promise<AiStructuredResult<unknown>> => ({ data: request.validate({ reply: 'ok' }),
    provider: 'shopaikey', model: 'fixture', reportedModel: 'fixture', inputTokens: 5, outputTokens: 2, latencyMs: 1 }));
  const provider: AiProvider = { name: 'shopaikey', model: 'fixture',
    generateStructured: <T>(request: AiStructuredRequest<T>) => generate(request) as Promise<AiStructuredResult<T>> };
  const request = (task: string): AiStructuredRequest<boolean> => ({ task, systemPrompt: 'Synthetic fixture only.', input: { word: 'fixture' },
    schemaName: 'Fixture', modelOptions: { maxOutputTokens: 64 }, validate: raw => (raw as { reply: string }).reply === 'ok' });
  const open = () => SyntheticCampaign.open(execution, plan, options.actorId, options.campaignId, options.pricedModels);
  return { options, ledger, execution, provider, generate, request, open };
}

describe('synthetic campaign shared budget boundary (no HTTP or SQL)', () => {
  it('uses one root and monotonically shared attempts across the whole manifest', async () => {
    const h = harness(), campaign = await h.open();
    await campaign.generate('first', h.provider, h.request('first'));
    await campaign.generate('second', h.provider, h.request('second'));
    expect(h.ledger.open).toHaveBeenCalledTimes(1); expect(h.generate).toHaveBeenCalledTimes(2);
    expect(h.ledger.reserve.mock.calls.map(([root]) => root.executionId)).toEqual([h.options.campaignId, h.options.campaignId]);
    expect(campaign.envelope.counters.attempts).toBe(2); expect(h.ledger.settle).toHaveBeenCalledTimes(2);
    await expect(campaign.generate('first', h.provider, h.request('first'))).rejects.toMatchObject({ code: 'SYNTHETIC_CAMPAIGN_STOPPED' });
    expect(h.generate).toHaveBeenCalledTimes(2);
  });
  it('holds unknown usage and stops subsequent cases without retry or a new root', async () => {
    const h = harness(); h.generate.mockImplementationOnce(async () => ({
      data: true, provider: 'shopaikey', model: 'fixture', reportedModel: 'fixture', inputTokens: null, outputTokens: null, latencyMs: 1,
    }));
    const campaign = await h.open();
    await expect(campaign.generate('first', h.provider, h.request('first'))).rejects.toMatchObject({ code: 'SYNTHETIC_CAMPAIGN_USAGE_UNKNOWN' });
    expect(h.ledger.unknown).toHaveBeenCalledTimes(1); expect(h.ledger.release).not.toHaveBeenCalled();
    expect(campaign.envelope.counters.heldTokens).toBeGreaterThan(0);
    await expect(campaign.generate('second', h.provider, h.request('second'))).rejects.toMatchObject({ code: 'SYNTHETIC_CAMPAIGN_STOPPED' });
    expect(h.generate).toHaveBeenCalledTimes(1); expect(h.ledger.open).toHaveBeenCalledTimes(1);
  });
  it('settles metered invalid output and stops instead of resetting a repair budget', async () => {
    const h = harness(); h.generate.mockImplementationOnce(async (request) => {
      request.observeUsage?.({ inputTokens: 7, outputTokens: 3 });
      throw new AiInvalidResponseError('synthetic invalid output');
    });
    const campaign = await h.open();
    await expect(campaign.generate('first', h.provider, h.request('first'))).rejects.toBeInstanceOf(AiInvalidResponseError);
    expect(h.ledger.settle).toHaveBeenCalledTimes(1);
    await expect(campaign.generate('second', h.provider, h.request('second'))).rejects.toBeInstanceOf(SyntheticCampaignError);
    expect(h.generate).toHaveBeenCalledTimes(1);
  });
  it('rejects unlisted models/cases and cancellation before provider dispatch', async () => {
    const h = harness(), campaign = await h.open();
    await expect(campaign.generate('foreign', h.provider, h.request('foreign'))).rejects.toMatchObject({ code: 'SYNTHETIC_CAMPAIGN_CONFIG_INVALID' });
    await expect(campaign.generate('first', { ...h.provider, model: 'unpriced' }, h.request('first'))).rejects.toMatchObject({ code: 'SYNTHETIC_CAMPAIGN_CONFIG_INVALID' });
    campaign.envelope.controller.abort();
    await expect(campaign.generate('first', h.provider, h.request('first'))).rejects.toBeDefined();
    expect(h.ledger.reserve).not.toHaveBeenCalled(); expect(h.generate).not.toHaveBeenCalled();
  });
  it.each([
    { AI_SYNTHETIC_CAMPAIGN_APPROVED: undefined }, { AI_SYNTHETIC_CAMPAIGN_SCOPE: 'different' },
    { NODE_ENV: 'production' }, { DB_HOST: 'prod.internal' }, { DB_NAME: 'VIntern_Dev' },
    { DB_USERNAME: 'sa' }, { AI_EXECUTION_MODE: 'off' }, { AI_EXECUTION_CUTOVER_ACK: 'false' },
    { AI_EXECUTION_RATE_CARD_JSON: undefined }, { AI_EXECUTION_MAX_COST_MICROS: undefined },
    { AI_EXECUTION_ACTOR_QUOTA_MICROS: undefined }, { AI_EXECUTION_MAX_TOTAL_TOKENS: '999999999' },
    { AI_SYNTHETIC_CAMPAIGN_ACTOR_ID: 'not-a-uuid' }, { AI_SYNTHETIC_CAMPAIGN_ID: undefined },
  ])('fails closed before connecting for unsafe or unapproved configuration %j', (patch) => {
    expect(() => campaignConfiguration({ ...environment(), ...patch }, plan)).toThrow();
  });
  it('static CLI generation paths route through one campaign session and preserve non-generation modes', () => {
    const legacy=readFileSync(resolve(__dirname,'../../../test/business-agent-live.cjs'),'utf8');
    expect(legacy.indexOf("throw new Error('LEGACY_G2_LIVE_GATE_DISABLED")).toBeLessThan(legacy.indexOf('require("reflect-metadata")'));
    for (const script of ['shopaikey-readiness.ts', 'shopaikey-text-pilot.ts']) {
      const text = readFileSync(resolve(__dirname, '../../../scripts', script), 'utf8');
      expect(text).toContain('openSyntheticCampaign'); expect(text).toContain('campaign.generate(');
      expect(text).not.toMatch(/provider\.generateStructured\s*\(/);
      expect(text).toContain('finally'); expect(text).toContain('session');
    }
    const readiness = readFileSync(resolve(__dirname, '../../../scripts/shopaikey-readiness.ts'), 'utf8');
    const pilot = readFileSync(resolve(__dirname, '../../../scripts/shopaikey-text-pilot.ts'), 'utf8');
    expect(readiness).toContain("mode === '--smoke' ? await openSyntheticCampaign");
    expect(pilot.indexOf("mode === '--plan'")).toBeLessThan(pilot.indexOf('campaignConfiguration(process.env'));
    const factory = readFileSync(resolve(__dirname, '../../../scripts/synthetic-campaign-cli.ts'), 'utf8');
    expect(factory).not.toMatch(/runMigrations\(|migrationsRun:\s*true|from ['"].*app\.module|import ['"]dotenv\/config/);
    expect(factory).toContain("@LockOwner='Session'"); expect(factory).toContain('SYNTHETIC_CAMPAIGN_ALREADY_STARTED');
  });
});
