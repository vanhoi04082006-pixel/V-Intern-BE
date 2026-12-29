import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { AuditLog } from '../audit/entities/audit-log.entity';
import { PermissionsService } from '../rbac/permissions.service';
import { AiRuntimePolicy, validateAiRuntimePolicy } from './ai-runtime-policy';
import { getAiSourceSettings, saveAiSourceSettings } from './ai-source-settings';
@Injectable()
export class AiRuntimeService {
  constructor(private readonly db: DataSource, private readonly config: ConfigService, private readonly permissions: PermissionsService) {}
  async effective() {
    const defaults: AiRuntimePolicy = { model: this.config.get<string>('AI_MODEL', ''), timeoutMs: Number(this.config.get('AI_TIMEOUT_MS', 60000)), maxRetries: Number(this.config.get('AI_MAX_RETRIES', 2)), version: 0 };
    if (this.config.get('AI_SOURCE_EXPLICIT_GEMINI')) return { policy: defaults, source: 'administrator_choice' as const };
    const [row]: Array<{ value: string }> = await this.db.query("SELECT value FROM system_settings WHERE settingKey='ai.runtime'");
    if (!row) return { policy: defaults, source: 'environment' as const };
    try { return { policy: validateAiRuntimePolicy(JSON.parse(row.value)), source: 'database' as const }; }
    catch { return { policy: defaults, source: 'invalid_database_fallback' as const }; }
  }
  private async authorize(actor: string) { if (!await this.permissions.hasRole(actor, 'admin')) throw new ForbiddenException('AI runtime configuration is restricted to administrators.'); }
  async get(actor: string) {
    await this.authorize(actor);
    const provider = this.config.get<string>('AI_PROVIDER', '').trim().toLowerCase() || null;
    return { ...await this.effective(), provider, credentialsConfigured: provider === 'ollama' ? Boolean(this.config.get('OLLAMA_MODEL')) : Boolean(this.config.get(provider === 'shopaikey' ? 'SHOPAIKEY_API_KEY' : 'AI_API_KEY')), appliesTo: ['shopaikey','ollama'].includes(provider ?? '') ? [] : ['interviewer', 'interview-evaluator', 'planner', 'mentor', 'code-review', 'evaluation-assistance', 'recommendations'] };
  }
  async update(actor: string, raw: unknown) {
    await this.authorize(actor);
    if (this.config.get('AI_SOURCE_EXPLICIT_GEMINI') ||
      ['shopaikey','ollama','mock','openai','compatible'].includes(this.config.get<string>('AI_PROVIDER', '').trim().toLowerCase())) {
      throw new ConflictException({ code: 'AI_CONFIG_MANAGED_BY_DEPLOYMENT', message: 'Provider này dùng cấu hình model của môi trường triển khai.' });
    }
    const input = validateAiRuntimePolicy(raw);
    await this.db.transaction(async em => {
      const [row]: Array<{ value: string }> = await em.query("SELECT value FROM system_settings WITH(UPDLOCK,HOLDLOCK) WHERE settingKey='ai.runtime'");
      let version = 0;
      if (row) { try { version = validateAiRuntimePolicy(JSON.parse(row.value)).version; } catch { /* Allow an administrator to repair malformed stored configuration. */ } }
      if (input.version !== version) throw new ConflictException({ code: 'AI_CONFIG_VERSION_CONFLICT', message: 'Cấu hình đã thay đổi. Hãy tải lại trước khi lưu.' });
      const policy = { ...input, version: version + 1 };
      if (row) await em.query("UPDATE system_settings SET value=@0,updatedAt=SYSUTCDATETIME() WHERE settingKey='ai.runtime'", [JSON.stringify(policy)]);
      else await em.query("INSERT INTO system_settings(settingKey,value,description) VALUES('ai.runtime',@0,N'Cấu hình model và giới hạn lời gọi AI; không chứa secret.')", [JSON.stringify(policy)]);
      await em.insert(AuditLog, { actorId: actor, action: 'ai.configuration.updated', targetType: 'system_setting', targetId: 'ai.runtime', detail: JSON.stringify(policy), ip: null, userAgent: null });
    });
    return this.get(actor);
  }
  async getSource(actor: string) {
    await this.authorize(actor);
    return getAiSourceSettings(this.db, this.config);
  }
  async saveSource(actor: string, input: unknown) {
    await this.authorize(actor);
    return saveAiSourceSettings(this.db, this.config, actor, input);
  }
}
