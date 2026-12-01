import type { AiProvider, AiStructuredRequest, AiStructuredResult } from '../ai-provider.interface';
import { AiExecutionService } from '../execution/ai-execution.service';
import type { AiExecutionEnvelope } from '../execution/execution-contracts';

export interface SyntheticCampaignPlan {
  scope: 'readiness' | 'text-pilot';
  models: readonly string[];
  cases: readonly string[];
  maximumOutputTokens: number;
}
export class SyntheticCampaignError extends Error {
  constructor(readonly code: 'SYNTHETIC_CAMPAIGN_NOT_APPROVED' | 'SYNTHETIC_CAMPAIGN_CONFIG_INVALID' |
    'SYNTHETIC_CAMPAIGN_ALREADY_STARTED' | 'SYNTHETIC_CAMPAIGN_STOPPED' | 'SYNTHETIC_CAMPAIGN_USAGE_UNKNOWN') {
    super(code); this.name = 'SyntheticCampaignError';
  }
}
export const campaignErrorCode = (error: unknown): string | undefined =>
  error instanceof SyntheticCampaignError ? error.code : undefined;

/** A server-owned, sequential synthetic campaign. The whole manifest shares
 * one SQL budget/deadline. It does not retry, repair, resume or silently start
 * a new root. Monetary admission is an estimate, not a provider billing cap.
 */
export class SyntheticCampaign {
  private stopped = false;
  private busy = false;
  private readonly completed = new Set<string>();
  get terminalStatus():'committed'|'failed'{return !this.stopped&&this.completed.size===this.plan.models.length*this.plan.cases.length?'committed':'failed';}
  private constructor(private readonly execution: AiExecutionService, readonly envelope: AiExecutionEnvelope,
    private readonly plan: SyntheticCampaignPlan, private readonly pricedModels: ReadonlySet<string>) {}

  static async open(execution: AiExecutionService, plan: SyntheticCampaignPlan, actorId: string,
    campaignId: string, pricedModels: ReadonlySet<string>): Promise<SyntheticCampaign> {
    if (!plan.models.length || !plan.cases.length || plan.models.length * plan.cases.length > 12 ||
      new Set(plan.models).size !== plan.models.length || new Set(plan.cases).size !== plan.cases.length ||
      !Number.isSafeInteger(plan.maximumOutputTokens) || plan.maximumOutputTokens < 1 || plan.maximumOutputTokens > 1024) {
      throw new SyntheticCampaignError('SYNTHETIC_CAMPAIGN_CONFIG_INVALID');
    }
    const envelope = await execution.prepare({ feature: `synthetic.${plan.scope}`, userId: actorId,
      resourceType: 'synthetic_campaign', resourceId: campaignId, executionSeedId: campaignId,
      promptVersion: 'synthetic-campaign-v1', request: { task: `synthetic.${plan.scope}`,
        systemPrompt: 'Server-owned synthetic qualification campaign; no real personal data.',
        input: { models: [...plan.models], cases: [...plan.cases], maximumOutputTokens: plan.maximumOutputTokens },
        schemaName: 'SyntheticCampaignManifest', validate: () => true } });
    if (envelope.mode !== 'enforce' || envelope.limits.maximumAttempts > plan.models.length * plan.cases.length ||
      envelope.limits.maximumOutputTokens > plan.maximumOutputTokens || envelope.limits.maximumConcurrent !== 1 ||
      plan.models.some((model) => !pricedModels.has(`shopaikey:${model}`))) {
      throw new SyntheticCampaignError('SYNTHETIC_CAMPAIGN_CONFIG_INVALID');
    }
    return new SyntheticCampaign(execution, envelope, plan, pricedModels);
  }

  async generate<T>(caseId: string, provider: AiProvider, request: AiStructuredRequest<T>): Promise<AiStructuredResult<T>> {
    const identity = `${provider.model}:${caseId}`;
    if (this.stopped || this.busy || this.completed.has(identity)) throw new SyntheticCampaignError('SYNTHETIC_CAMPAIGN_STOPPED');
    if (provider.name !== 'shopaikey' || !this.plan.models.includes(provider.model) || !this.plan.cases.includes(caseId) ||
      request.document || request.execution || request.task !== caseId || !request.modelOptions?.maxOutputTokens ||
      request.modelOptions.maxOutputTokens > this.plan.maximumOutputTokens) {
      throw new SyntheticCampaignError('SYNTHETIC_CAMPAIGN_CONFIG_INVALID');
    }
    this.busy = true;
    try {
      const result = await this.execution.attempt(this.envelope, { provider: provider.name, model: provider.model, phase: 'initial' },
        request, (bounded, signal) => provider.generateStructured(bounded, signal));
      const actual = result.reportedModel ?? result.model;
      if (!Number.isSafeInteger(result.inputTokens) || Number(result.inputTokens) < 0 ||
        !Number.isSafeInteger(result.billedOutputTokens ?? result.outputTokens) || Number(result.billedOutputTokens ?? result.outputTokens) < 0 ||
        !this.pricedModels.has(`${result.provider}:${actual}`)) {
        throw new SyntheticCampaignError('SYNTHETIC_CAMPAIGN_USAGE_UNKNOWN');
      }
      this.completed.add(identity);
      return result;
    } catch (error) {
      // An unknown transport/billing outcome stays held in SqlAiLedger.
      // No later case or rerun in this process is admitted after a failure.
      this.stopped = true;
      throw error;
    } finally { this.busy = false; }
  }
}
