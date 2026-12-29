import { BadRequestException, ConflictException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, EntityManager } from 'typeorm';
import { z } from 'zod';
import { lockActiveAdmin } from '../rbac/active-admin';
import { openToken, sealToken } from '../github/github-security';
import { localPolicyDefaults, readLocalPolicy } from './operations/local-ai-policy';
import { createOllamaHttp } from './transport/ollama-http';
import { ollamaNetwork } from './transport/ollama-network';
import type { AiFetchLike } from './ai-provider.interface';

const setting = 'ai.source.selection';
const provider = z.enum(['deployment', 'ollama', 'shopaikey', 'gemini', 'openai', 'compatible']);
const model = z.string().max(100).regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/).refine(value => !/^sk-/i.test(value));
const fields = z.object({
  version: z.number().int().min(0).max(2_147_483_646),
  provider,
  model: model.optional(),
  connection: z.string().regex(/^[a-z0-9_-]{1,48}$/).optional(),
}).strict();
const storedSchema = fields.extend({
  credentials: z.record(z.string().regex(/^[a-z0-9_:-]{1,64}$/), z.string().min(1).max(1300)).optional(),
});
const inputSchema = fields.extend({ apiKey: z.string().min(8).max(512).regex(/^[\x21-\x7E]+$/).optional() });
type Source = z.infer<typeof storedSchema>;

const compatibleGateways = z.record(z.string().regex(/^[a-z0-9_-]{1,48}$/), z.object({
  label: z.string().min(1).max(64),
  baseUrl: z.string().max(250),
  networks: z.array(z.string()).min(1).max(32),
})).default({});

function gateways(config: ConfigService) {
  const data: unknown = JSON.parse(config.get<string>('AI_COMPATIBLE_GATEWAYS_JSON', '{}'));
  return compatibleGateways.parse(data);
}

export function compatibleConnection(config: ConfigService, connection: string) {
  const registered = gateways(config);
  if (!Object.hasOwn(registered, connection)) throw new BadRequestException('Kết nối này chưa được đăng ký trên máy chủ.');
  const gateway = registered[connection];
  const base = new URL(gateway.baseUrl);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash ||
    !/^\/(?:[a-zA-Z0-9_-]+\/?)*$/.test(base.pathname) || ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) {
    throw new BadRequestException('Địa chỉ kết nối phải là HTTPS và đã được máy chủ cho phép.');
  }
  const root = base.pathname.replace(/\/$/, '');
  ollamaNetwork(base.origin, gateway.networks);
  const transport: AiFetchLike = createOllamaHttp(base.origin, gateway.networks, undefined, { POST: [root + '/chat/completions'] });
  return { endpoint: base.origin + root + '/chat/completions', transport };
}

const defaults: Source = { provider: 'deployment', version: 0 };
async function readSource(db: DataSource | EntityManager, lock = false): Promise<Source> {
  const sql = lock
    ? 'SELECT value FROM system_settings WITH (UPDLOCK,HOLDLOCK) WHERE settingKey=@0'
    : 'SELECT value FROM system_settings WHERE settingKey=@0';
  const [row]: { value: string }[] = await db.query(sql, [setting]);
  return row ? storedSchema.parse(JSON.parse(row.value)) : defaults;
}

function cloudAllowed(config: ConfigService) {
  return config.get('AI_LOCAL_ONLY') !== 'true' && config.get('AI_PROVIDER') !== 'mock';
}
const keyContext = (source: Source) => `vintern:ai-source:${source.provider}:${source.connection ?? ''}`;
const credentialId = (source: Source) => source.connection ? `${source.provider}:${source.connection}` : source.provider;
const encryptKey = (config: ConfigService) => config.get<string>('AI_SOURCE_ENCRYPTION_KEY', '');
const encryptionReady = (config: ConfigService) => Buffer.from(encryptKey(config), 'base64').length === 32;
const configuredCredential = (source: Source, config: ConfigService) => source.provider === 'gemini'
  ? (config.get('AI_SOURCE_ENV_GEMINI_KEY') ?? config.get<string>('AI_API_KEY', ''))
  : source.provider === 'openai' ? config.get<string>('OPENAI_API_KEY', '')
    : source.provider === 'shopaikey' ? config.get<string>('SHOPAIKEY_API_KEY', '') : '';

export async function getAiSourceSettings(db: DataSource, config: ConfigService) {
  const stored = await readSource(db).catch(() => null);
  const connections = Object.entries(gateways(config)).map(([id, gateway]) => ({ id, label: gateway.label }));
  return {
    configured: stored ? { provider: stored.provider, model: stored.model, connection: stored.connection,
      version: stored.version, savedKeys: Object.keys(stored.credentials ?? {}) } : null,
    activeProvider: config.get<string>('AI_PROVIDER', '') || null,
    activeVersion: Number(config.get('AI_SOURCE_ACTIVE_VERSION', 0)),
    cloudAllowed: cloudAllowed(config), encryptionReady: encryptionReady(config), connections,
    configurationError: Boolean(config.get('AI_SOURCE_CONFIGURATION_ERROR')),
  };
}

export async function saveAiSourceSettings(db: DataSource, config: ConfigService, actor: string, body: unknown) {
  const parsed = inputSchema.safeParse(body);
  if (!parsed.success) throw new BadRequestException('Cấu hình nguồn AI chưa hợp lệ.');
  const input = parsed.data;
  const managedCloud = ['shopaikey', 'gemini', 'openai', 'compatible'].includes(input.provider);
  if (managedCloud && !cloudAllowed(config)) throw new BadRequestException('Máy chủ đang giới hạn AI chạy tại chỗ.');
  if (config.get('AI_PROVIDER') === 'mock') throw new BadRequestException('Phiên bản kiểm thử không cho đổi nguồn AI.');
  if (managedCloud && input.provider !== 'shopaikey' && !input.model) throw new BadRequestException('Nhập mã mô hình AI.');
  if (input.provider === 'gemini' && !/^gemini[a-z0-9._-]{1,100}$/.test(input.model ?? '')) throw new BadRequestException('Nhập mã mô hình Gemini.');
  if (input.provider === 'compatible') compatibleConnection(config, input.connection ?? '');
  if (input.provider === 'ollama') {
    const local = await readLocalPolicy(db, config);
    if (local.invalid || !(local.policy.model || localPolicyDefaults(config).model)) throw new BadRequestException('Lưu mô hình và địa chỉ Ollama trước khi chọn nguồn này.');
  }
  if (input.apiKey && (!managedCloud || !encryptionReady(config))) throw new BadRequestException('Máy chủ cần khóa mã hóa riêng để lưu khóa truy cập AI.');
  await db.transaction(async em => {
    await lockActiveAdmin(em, actor, 'settings.update');
    const current = await readSource(em, true);
    if (input.version !== current.version) throw new ConflictException('Cấu hình đã đổi. Tải lại trang trước khi lưu.');
    const next: Source = { provider: input.provider, version: current.version + 1,
      ...(managedCloud && input.provider !== 'shopaikey' && { model: input.model }), ...(input.provider === 'compatible' && { connection: input.connection }) };
    const credentials = { ...current.credentials };
    if (input.apiKey) credentials[credentialId(next)] = sealToken(input.apiKey, encryptKey(config), keyContext(next));
    if (managedCloud && !credentials[credentialId(next)] && !configuredCredential(next, config)) throw new BadRequestException('Chưa có khóa truy cập cho dịch vụ đã chọn.');
    const serialized = JSON.stringify({ ...next, credentials });
    if (current.version) await em.query('UPDATE system_settings SET value=@0,updatedAt=SYSUTCDATETIME() WHERE settingKey=@1', [serialized, setting]);
    else await em.query('INSERT INTO system_settings(settingKey,value) VALUES(@0,@1)', [setting, serialized]);
    await em.query("INSERT INTO audit_logs(actorId,action,targetType,targetId,detail) VALUES(@0,'ai.source.saved','system_setting',@1,@2)",
      [actor, setting, JSON.stringify({ provider: next.provider, version: next.version })]);
  });
  return getAiSourceSettings(db, config);
}

/** Applied at Backend startup so every worker shares one provider. */
export async function applyAiSourceSettings(db: DataSource, config: ConfigService) {
  if (!db.isInitialized || config.get('AI_PROVIDER') === 'mock') return null;
  try {
    const source = await readSource(db);
    config.set('AI_SOURCE_ACTIVE_VERSION', source.version);
    if (source.provider === 'deployment') return null;
    if (source.provider !== 'ollama' && !cloudAllowed(config)) throw new Error('Cloud services are disabled.');
    const sealedKey = source.credentials?.[credentialId(source)];
    const apiKey = sealedKey ? openToken(sealedKey, encryptKey(config), keyContext(source)) : configuredCredential(source, config);
    if (source.provider !== 'ollama' && (!apiKey || (source.provider !== 'shopaikey' && !source.model))) throw new Error('AI service needs its model and key.');
    const connection = source.provider === 'compatible' ? compatibleConnection(config, source.connection ?? '') : undefined;
    config.set('AI_SOURCE_ENV_GEMINI_KEY', config.get<string>('AI_API_KEY', ''));
    config.set('AI_PROVIDER', source.provider);
    config.set('ai.provider', source.provider);
    return { source, apiKey, connection };
  } catch {
    config.set('AI_SOURCE_CONFIGURATION_ERROR', true);
    config.set('AI_PROVIDER', '');
    config.set('ai.provider', '');
    return null;
  }
}
