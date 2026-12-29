import { Module, Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getDataSourceToken, TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AiRun } from './entities/ai-run.entity';
import { AiService } from './ai.service';
import { AiProvider, AI_PROVIDER_TOKEN } from './ai-provider.interface';
import { GeminiProvider } from './providers/gemini.provider';
import { RbacModule } from '../rbac/rbac.module';
import { AiRuntimeService } from './ai-runtime.service';
import { AiRuntimeController } from './ai-runtime.controller';
import { KnowledgeModule } from '../knowledge/knowledge.module';
import { AgentPersistenceModule } from '../agents/persistence.module';
import { BusinessAgentEngine } from '../agents/runtime/business-agent-engine';
import { BusinessAgentScope } from '../agents/runtime/business-agent-scope.service';
import { ShopAiKeyRouter } from './shopaikey-router';
import { AiExecutionService } from './execution/ai-execution.service';
import { SqlAiLedger } from './execution/sql-ai-ledger';
import { AI_LEDGER } from './execution/execution-contracts';
import { ExecutionStrategyPolicy } from './execution/execution-strategy';
import { AiOperationsService } from './operations/ai-operations.service';
import { AiOperationsController } from './operations/ai-operations.controller';
import { AiGovernanceService } from './governance/ai-governance.service';
import { AiGovernanceController } from './governance/ai-governance.controller';
import {AiAccountingService} from './operations/ai-accounting.service';
import {AiAccountingController} from './operations/ai-accounting.controller';
import { OllamaProvider } from './providers/ollama.provider';
import { CompatibleChatProvider } from './providers/compatible-chat.provider';
import { applyAiSourceSettings } from './ai-source-settings';
import { SqlLocalAdmission } from './execution/sql-local-admission';
import { MockAiProvider } from './providers/mock.provider';
import { readLocalPolicy } from './operations/local-ai-policy';

/**
 * AI CORE module (Phase 4, spec 21/23/25).
 *
 * Provider resolution (spec 23/26):
 * - AI_PROVIDER unset           → NULL provider: every AI call fails
 *   honestly with AI_PROVIDER_UNAVAILABLE. NO fake fallback (spec 25).
 * - AI_PROVIDER=gemini          → real GeminiProvider (AI_API_KEY/AI_MODEL
 *   required — missing key fails FAST at boot, never mid-interview).
 * - any other code              → boot failure (typo-safe configuration).
 *
 * Tests override the AI_PROVIDER_TOKEN with a deterministic TestAIProvider
 * (spec 24/25/60); nothing here ever falls back to it at runtime.
 */
export async function resolveProvider(cs: ConfigService, db: DataSource): Promise<AiProvider | ShopAiKeyRouter | null> {
  const selected = await applyAiSourceSettings(db, cs);
  if (selected?.source.provider === 'openai' || selected?.source.provider === 'compatible') {
    cs.set('AI_API_KEY', selected.apiKey);
    cs.set('AI_MODEL', selected.source.model);
    return new CompatibleChatProvider(selected.source.provider, selected.source.model!, selected.apiKey,
      selected.connection?.endpoint ?? 'https://api.openai.com/v1/chat/completions', selected.connection?.transport);
  }
  if (selected?.source.provider === 'gemini') {
    cs.set('AI_SOURCE_EXPLICIT_GEMINI', true);
    cs.set('AI_API_KEY', selected.apiKey);
    cs.set('AI_MODEL', selected.source.model);
  }
  if (selected?.source.provider === 'shopaikey') cs.set('SHOPAIKEY_API_KEY', selected.apiKey);
  const code = (cs.get<string>('AI_PROVIDER') ?? '').trim().toLowerCase();
  if (cs.get<string>('AI_LOCAL_ONLY') === 'true' && code && !['ollama','mock'].includes(code)) throw Error('AI_LOCAL_ONLY forbids cloud providers.');
  if (!code) return null;
  if(code==='mock')return new MockAiProvider(cs,new SqlLocalAdmission(db,cs));
  if (code === 'ollama') {
    try {
    if(cs.get('NODE_TLS_REJECT_UNAUTHORIZED')==='0')throw Error('Ollama requires TLS certificate verification.');
    const stored=await readLocalPolicy(db,cs);
    if(stored.invalid){cs.set('LOCAL_AI_CONFIG_ERROR',true);return null;}
    const p=stored.policy;cs.set('LOCAL_AI_POLICY_VERSION',p.version);cs.set('LOCAL_AI_POLICY_SOURCE',stored.source);
    for(const [key,value]of Object.entries({OLLAMA_BASE_URL:p.endpoint,OLLAMA_MODEL:p.model,OLLAMA_MODEL_MAP_JSON:JSON.stringify(p.modelMap),OLLAMA_TIMEOUT_MS:p.timeoutMs,OLLAMA_CONTEXT_TOKENS:p.contextTokens,OLLAMA_MAX_OUTPUT_TOKENS:p.maxOutputTokens,OLLAMA_KEEP_ALIVE_SECONDS:p.keepAliveSeconds,AI_MAX_RETRIES:p.maxRetries,'ai.maxRetries':p.maxRetries}))cs.set(key,value);
    if(!p.model)return null;
    return new OllamaProvider({
    endpoint: cs.get<string>('OLLAMA_BASE_URL','http://127.0.0.1:11434'),
    model: cs.get<string>('OLLAMA_MODEL',''), timeoutMs:Number(cs.get('OLLAMA_TIMEOUT_MS',60000)),
    contextTokens:Number(cs.get('OLLAMA_CONTEXT_TOKENS',4096)), maxOutputTokens:Number(cs.get('OLLAMA_MAX_OUTPUT_TOKENS',1024)),
    keepAliveSeconds:Number(cs.get('OLLAMA_KEEP_ALIVE_SECONDS',60)),
    allowedOrigins:JSON.parse(cs.get<string>('OLLAMA_ALLOWED_ORIGINS','[]')) as string[],
    allowedNetworks:JSON.parse(cs.get<string>('OLLAMA_ALLOWED_NETWORKS_JSON','[]')) as string[],
    allowPrivateHttp:cs.get('OLLAMA_ALLOW_PRIVATE_HTTP')==='true',
    authToken:cs.get<string>('OLLAMA_BEARER_TOKEN',''),
    modelMap:JSON.parse(cs.get<string>('OLLAMA_MODEL_MAP_JSON','{}')) as Record<string,string>,
    ...(cs.get<string>('OLLAMA_PDF_RENDERER')?{pdf:{executable:cs.get<string>('OLLAMA_PDF_RENDERER')!,storageRoot:cs.get<string>('PROJECT_STORAGE_ROOT',process.cwd()),maxPages:Number(cs.get('OLLAMA_PDF_MAX_PAGES',3)),maxBytes:Number(cs.get('OLLAMA_PDF_MAX_IMAGE_BYTES',8388608)),scalePixels:Number(cs.get('OLLAMA_PDF_SCALE_PIXELS',1280)),timeoutMs:Number(cs.get('OLLAMA_PDF_RENDER_TIMEOUT_MS',30000))}}:{}),
  },new SqlLocalAdmission(db,cs));
    } catch {
      // An invalid/unavailable optional AI configuration must never take down non-AI domain APIs.
      // No automatic provider substitution; operations reports the configuration error.
      cs.set('LOCAL_AI_CONFIG_ERROR',true);
      return null;
    }
  }
  if (code === 'shopaikey') return new ShopAiKeyRouter(cs, db);
  if (code === 'gemini') {
    const apiKey = cs.get<string>('AI_API_KEY') ?? '';
    const model = cs.get<string>('AI_MODEL') ?? '';
    if (!apiKey || !model) {
      throw new Error(
        'CONFIG ERROR: AI_PROVIDER=gemini requires AI_API_KEY and AI_MODEL. ' +
          'Refusing to boot with a half-configured AI provider.',
      );
    }
    return new GeminiProvider({
      apiKey,
      model,
      timeoutMs: Number(cs.get<string>('AI_TIMEOUT_MS', '60000')),
    });
  }
  throw new Error(
    'CONFIG ERROR: AI_PROVIDER must be gemini, shopaikey, ollama or unset.',
  );
}

const AiProviderTokenProvider: Provider = {
  provide: AI_PROVIDER_TOKEN,
  inject: [ConfigService, getDataSourceToken()],
  useFactory: resolveProvider,
};

@Module({
  imports: [RbacModule, KnowledgeModule, AgentPersistenceModule, TypeOrmModule.forFeature([AiRun])],
  controllers: [AiRuntimeController,AiOperationsController,AiGovernanceController,AiAccountingController],
  providers: [AiRuntimeService, AiProviderTokenProvider, BusinessAgentScope, BusinessAgentEngine, SqlAiLedger, { provide: AI_LEDGER, useExisting: SqlAiLedger }, AiExecutionService, ExecutionStrategyPolicy, AiOperationsService, AiAccountingService,AiGovernanceService,AiService],
  exports: [AiService],
})
export class AiModule {}
