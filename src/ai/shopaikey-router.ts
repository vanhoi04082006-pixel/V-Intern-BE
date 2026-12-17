import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import { AiProviderUnavailableError, AiGatewayBudgetError, AiProviderTimeoutError, AiInvalidResponseError, isRetryableAiError } from './ai-errors';
import type { AiProvider, AiStructuredRequest, AiTokenUsage } from './ai-provider.interface';
import { GeminiProvider } from './providers/gemini.provider';
import { ShopAiKeyProvider } from './providers/shopaikey.provider';
import { estimateGatewayCharge, quoteGatewayRequest, ShopAiKeyBudget } from './shopaikey-budget';
import { isShopAiKeyRoute, shopAiKeyPolicyVersion, resolveShopAiKeyProfiles, shopAiKeyRoutes, type ShopAiKeyProfile } from './shopaikey-model-registry';

function positiveInt(raw: string | undefined, max: number, name: string): number {
  if (!raw || !/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > max) throw new Error(`Invalid ${name}.`);
  return Number(raw);
}

export class ShopAiKeyRouter {
  readonly name = 'shopaikey';
  readonly model = null;
  private readonly routes: ReturnType<typeof shopAiKeyRoutes>;
  private readonly key: string;
  private readonly outputCap?: number;
  private readonly budget: ShopAiKeyBudget;
  private readonly allowedActors: Set<string>;
  private readonly enabledRoutes: Set<string>;
  private readonly profiles: ReturnType<typeof resolveShopAiKeyProfiles>;

  constructor(config: ConfigService, db: DataSource) {
    this.key = config.get<string>('SHOPAIKEY_API_KEY', '');
    if (!this.key || /\s/.test(this.key)) throw new Error('Missing or invalid SHOPAIKEY_API_KEY.');
    this.routes = shopAiKeyRoutes(config.get<string>('SHOPAIKEY_ROUTE_OVERRIDES'));
    this.profiles = resolveShopAiKeyProfiles(config.get<string>('SHOPAIKEY_ANALYSIS_MODEL'));
    const cap = config.get<string>('SHOPAIKEY_OUTPUT_TOKEN_CAP');
    if (cap !== undefined) this.outputCap = positiveInt(cap, 32000, 'SHOPAIKEY_OUTPUT_TOKEN_CAP');
    this.budget = new ShopAiKeyBudget(db, positiveInt(config.get<string>('SHOPAIKEY_BUDGET_MICROCREDITS'), 1_000_000_000, 'SHOPAIKEY_BUDGET_MICROCREDITS'));
    this.allowedActors = new Set(config.get<string>('SHOPAIKEY_ALLOWED_ACTORS', '').toLowerCase().split(',').map(id => id.trim()).filter(Boolean));
    this.enabledRoutes = new Set(config.get<string>('SHOPAIKEY_ENABLED_ROUTES', '').split(',').map(id => id.trim()).filter(Boolean));
    if ([...this.allowedActors].some(id => !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))) throw new Error('Invalid SHOPAIKEY_ALLOWED_ACTORS.');
    if ([...this.enabledRoutes].some(id => !isShopAiKeyRoute(id))) throw new Error('Invalid SHOPAIKEY_ENABLED_ROUTES.');
  }

  policy(route: string, actor: string | null): string {
    if (!isShopAiKeyRoute(route) || (this.enabledRoutes.size && !this.enabledRoutes.has(route)) ||
        (this.allowedActors.size && (!actor || !this.allowedActors.has(actor.toLowerCase())))) {
      throw new AiProviderUnavailableError();
    }
    return shopAiKeyPolicyVersion(route, this.routes[route], this.outputCap, this.profiles);
  }

  resolve(route: string, actor: string | null, request: AiStructuredRequest<unknown>, allowFallback: boolean): AiProvider {
    this.policy(route, actor);
    if (!isShopAiKeyRoute(route)) throw new AiProviderUnavailableError();
    const selected = this.routes[route];
    const primary = this.profiles[selected.primary];
    const fallback = allowFallback && selected.fallback ? this.profiles[selected.fallback] : null;
    if (Boolean(request.document) !== (primary.capability === 'pdf')) throw new AiProviderUnavailableError();
    const minimumTimeoutMs = route === 'interview-coordinator' ? 30_000 : 0;
    return {
      name: this.provider(primary, minimumTimeoutMs).name,
      model: primary.model,
      generateStructured: async <T>(input: AiStructuredRequest<T>, signal?: AbortSignal) => {
        let cost = 0;
        const invoke = async (profile: ShopAiKeyProfile) => {
          const maxOutputTokens = Math.min(input.modelOptions?.maxOutputTokens ?? profile.outputTokens, profile.outputTokens, this.outputCap ?? Infinity);
          const usage: { receipt?: AiTokenUsage } = {};
          const bounded = {
            ...input,
            observeUsage: (receipt: AiTokenUsage) => {
              usage.receipt = receipt;
              input.observeUsage?.(receipt);
            },
            modelOptions: { ...input.modelOptions, maxOutputTokens, ...(profile.capability === 'pdf' && { thinkingLevel: 'low' as const }) },
          };
          const reservation = quoteGatewayRequest(profile, bounded, maxOutputTokens);
          signal?.throwIfAborted();
          const unified = input.execution?.mode === 'enforce';
          if (!unified) await this.budget.reserve(reservation);
          cost += reservation;
          signal?.throwIfAborted();
          try {
            const transport = this.provider(profile, minimumTimeoutMs);
            return input.execution
              ? await input.execution.attempt({ provider: transport.name, model: transport.model, phase: profile === primary ? 'initial' : 'fallback' }, bounded,
                (metered, attemptSignal) => transport.generateStructured(metered, signal ? AbortSignal.any([signal, attemptSignal]) : attemptSignal))
              : await transport.generateStructured(bounded, signal);
          } finally {
            const receipt = usage.receipt;
            const billable = profile.capability === 'pdf' ? receipt?.billedOutputTokens : receipt?.outputTokens;
            if (receipt?.inputTokens != null && billable != null && Number.isSafeInteger(receipt.inputTokens) && Number.isSafeInteger(billable) && receipt.inputTokens >= 0 && billable >= 0) {
              const actual = estimateGatewayCharge(profile, receipt.inputTokens, billable);
              if (!unified) await this.budget.settle(reservation, actual);
              cost += actual - reservation;
            }
          }
        };
        try {
          return { ...await invoke(primary), requestedModel: primary.model, fallbackUsed: false, estimatedMicrocredits: cost };
        } catch (error) {
          signal?.throwIfAborted();
          if (!fallback) throw error;
          if (error instanceof AiGatewayBudgetError || error instanceof AiProviderUnavailableError) throw error;
          if (!isRetryableAiError(error) && !(error instanceof AiProviderTimeoutError) && !(error instanceof AiInvalidResponseError)) throw error;
          return { ...await invoke(fallback), requestedModel: primary.model, fallbackUsed: true, estimatedMicrocredits: cost };
        }
      },
    };
  }

  private provider(profile: ShopAiKeyProfile, minimumTimeoutMs: number): AiProvider {
    const timeoutMs = Math.max(profile.timeoutMs, minimumTimeoutMs);
    return profile.capability === 'pdf'
      ? new GeminiProvider({ apiKey: this.key, model: profile.model, timeoutMs, shopAiKey: true })
      : new ShopAiKeyProvider(this.key, profile.model, timeoutMs, fetch, profile.capability === 'reasoning' ? 'low' : undefined);
  }
}
