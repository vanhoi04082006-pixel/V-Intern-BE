import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { AiExecutionService } from '../src/ai/execution/ai-execution.service';
import { SqlAiLedger } from '../src/ai/execution/sql-ai-ledger';
import { SyntheticCampaign, SyntheticCampaignError, type SyntheticCampaignPlan } from '../src/ai/evaluation/synthetic-campaign';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const positive = (value: string | undefined, max: number) => value !== undefined && /^\d+$/.test(value) &&
  Number.isSafeInteger(Number(value)) && Number(value) > 0 && Number(value) <= max;
const monetary = (value: string | undefined) => value !== undefined && /^\d{1,18}$/.test(value) && BigInt(value) > 0n;

/** Pure guard runs BEFORE database/network creation. Never loads .env, starts
 * AppModule, migrates, bootstraps users or creates a database. The operator
 * must explicitly approve a synthetic campaign and supply its finite limits.
 */
export function campaignConfiguration(env: NodeJS.ProcessEnv, plan: SyntheticCampaignPlan) {
  if (env.AI_SYNTHETIC_CAMPAIGN_APPROVED !== 'true' || env.AI_SYNTHETIC_CAMPAIGN_SCOPE !== plan.scope) {
    throw new SyntheticCampaignError('SYNTHETIC_CAMPAIGN_NOT_APPROVED');
  }
  if (env.NODE_ENV !== 'test' || !['127.0.0.1', 'localhost'].includes(env.DB_HOST ?? '') ||
    !/^VIntern_E2E_CI_\d+_\d+$/.test(env.DB_NAME ?? '') || env.DB_NAME !== env.E2E_DB_NAME ||
    !env.DB_USERNAME || /^(?:sa|dbo)$/i.test(env.DB_USERNAME) || !env.DB_PASSWORD ||
    (env.DB_PORT !== undefined && !positive(env.DB_PORT, 65535)) ||
    env.AI_EXECUTION_MODE !== 'enforce' || env.AI_EXECUTION_CUTOVER_ACK !== 'true' ||
    !uuid.test(env.AI_SYNTHETIC_CAMPAIGN_ID ?? '') || !uuid.test(env.AI_SYNTHETIC_CAMPAIGN_ACTOR_ID ?? '') ||
    !monetary(env.AI_EXECUTION_MAX_COST_MICROS) || !monetary(env.AI_EXECUTION_ACTOR_QUOTA_MICROS) || !monetary(env.AI_EXECUTION_ENV_QUOTA_MICROS) ||
    !positive(env.AI_EXECUTION_MAX_TOTAL_TOKENS, 200000) || !positive(env.AI_EXECUTION_DEADLINE_MS, 180000) ||
    !env.AI_EXECUTION_RATE_CARD_JSON) {
    throw new SyntheticCampaignError('SYNTHETIC_CAMPAIGN_CONFIG_INVALID');
  }
  let card: { unit?: unknown; rates?: Record<string, unknown> };
  try { card = JSON.parse(env.AI_EXECUTION_RATE_CARD_JSON) as typeof card; }
  catch { throw new SyntheticCampaignError('SYNTHETIC_CAMPAIGN_CONFIG_INVALID'); }
  if (!card || card.unit !== 'gateway_microcredit' || !card.rates ||
    plan.models.some((model) => !Object.hasOwn(card.rates!, `shopaikey:${model}`))) {
    throw new SyntheticCampaignError('SYNTHETIC_CAMPAIGN_CONFIG_INVALID');
  }
  const config = new ConfigService({
    NODE_ENV: 'test', AI_EXECUTION_MODE: 'enforce', AI_EXECUTION_CUTOVER_ACK: 'true',
    AI_EXECUTION_RATE_CARD_JSON: env.AI_EXECUTION_RATE_CARD_JSON,
    AI_EXECUTION_MAX_COST_MICROS: env.AI_EXECUTION_MAX_COST_MICROS,
    AI_EXECUTION_ACTOR_QUOTA_MICROS: env.AI_EXECUTION_ACTOR_QUOTA_MICROS,
    AI_EXECUTION_ENV_QUOTA_MICROS: env.AI_EXECUTION_ENV_QUOTA_MICROS,
    AI_EXECUTION_MAX_TOTAL_TOKENS: env.AI_EXECUTION_MAX_TOTAL_TOKENS,
    AI_EXECUTION_DEADLINE_MS: env.AI_EXECUTION_DEADLINE_MS,
    AI_EXECUTION_MAX_ATTEMPTS: plan.models.length * plan.cases.length,
    AI_EXECUTION_MAX_OUTPUT_TOKENS: plan.maximumOutputTokens,
    AI_EXECUTION_MAX_INPUT_TOKENS: 16000, AI_EXECUTION_MAX_PAYLOAD_BYTES: 65536,
    AI_EXECUTION_CONCURRENCY: 1, AI_EXECUTION_QUEUE_LIMIT: 1,
  });
  // Eagerly validate the entire rate card before opening SQL or provider HTTP.
  new AiExecutionService(config);
  return { config, pricedModels: new Set(Object.keys(card.rates)), campaignId: env.AI_SYNTHETIC_CAMPAIGN_ID!,
    actorId: env.AI_SYNTHETIC_CAMPAIGN_ACTOR_ID! };
}

export async function openSyntheticCampaign(plan: SyntheticCampaignPlan, env: NodeJS.ProcessEnv = process.env) {
  const options = campaignConfiguration(env, plan);
  const db = new DataSource({ type: 'mssql', host: env.DB_HOST, port: Number(env.DB_PORT ?? 1433),
    database: env.DB_NAME, username: env.DB_USERNAME, password: env.DB_PASSWORD,
    synchronize: false, migrationsRun: false, logging: false,
    connectionTimeout: 5000, requestTimeout: 5000,
    options: { encrypt: true, trustServerCertificate: true },
    pool: { min: 0, max: 2, idleTimeoutMillis: 5000 } });
  const owner = db.createQueryRunner();
  let locked = false;
  const releaseOwner = async () => {
    if (locked) await owner.query("EXEC sys.sp_releaseapplock @Resource=@0,@LockOwner='Session'", [`vintern-synthetic:${options.campaignId.toLowerCase()}`]);
    await owner.release();
  };
  try {
    await db.initialize();
    await owner.connect();
    const [claim]: Array<{ result: number }> = await owner.query(`DECLARE @r int;
      EXEC @r=sys.sp_getapplock @Resource=@0,@LockMode='Exclusive',@LockOwner='Session',@LockTimeout=0;
      SELECT @r result`, [`vintern-synthetic:${options.campaignId.toLowerCase()}`]);
    if (claim.result < 0) throw new SyntheticCampaignError('SYNTHETIC_CAMPAIGN_ALREADY_STARTED');
    locked = true;
    // Reusing a campaign ID is explicit fail-safe, never implicit paid replay.
    const prior: Array<{ id: string }> = await db.query('SELECT id FROM ai_executions WHERE id=@0', [options.campaignId]);
    if (prior.length) throw new SyntheticCampaignError('SYNTHETIC_CAMPAIGN_ALREADY_STARTED');
    const execution = new AiExecutionService(options.config, new SqlAiLedger(db, options.config));
    const campaign = await SyntheticCampaign.open(execution, plan, options.actorId, options.campaignId, options.pricedModels);
    return { campaign, close: async () => { try {
      await db.query("UPDATE ai_executions SET status=@1,updatedAt=SYSUTCDATETIME() WHERE id=@0 AND status IN('active','validated')",[campaign.envelope.executionId,campaign.terminalStatus]);
    } finally {try{await releaseOwner();}finally{if(db.isInitialized)await db.destroy();}} } };
  } catch (error) {
    try { if (db.isInitialized) await releaseOwner(); } finally { if (db.isInitialized) await db.destroy(); }
    throw error;
  }
}
