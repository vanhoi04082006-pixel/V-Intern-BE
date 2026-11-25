import type { DataSource } from 'typeorm';
import type { AiStructuredRequest } from './ai-provider.interface';
import { AiGatewayBudgetError } from './ai-errors';
import type { ShopAiKeyProfile } from './shopaikey-model-registry';

export function estimateGatewayCharge(profile: ShopAiKeyProfile, input: number, output: number): number {
  return Math.ceil(input * profile.input + output * profile.output);
}

export function quoteGatewayRequest(profile: ShopAiKeyProfile, request: AiStructuredRequest<unknown>, output: number): number {
  const text = Buffer.byteLength(JSON.stringify([request.systemPrompt, request.input, request.outputSchema]), 'utf8');
  const pages = request.document?.pageCount;
  // Gemini 3 bills PDF pages as visual input. Leave headroom above the provider's
  // page token estimates and settle the reservation against actual usage.
  const documentTokens = pages && Number.isSafeInteger(pages) && pages > 0 ? pages * 4096 : (request.document?.data.length ?? 0);
  return estimateGatewayCharge(profile, text + documentTokens + 512, output);
}

// This durable counter is denominated in microcredits of estimated ShopAIKey cost.
// An unknown outcome keeps its full reservation, including a killed worker.
export class ShopAiKeyBudget {
  constructor(private readonly db: DataSource, private readonly limit: number) {}

  reserve(quote: number) { return this.change(quote, true); }

  settle(quote: number, actual: number) { return this.change(actual - quote, false); }

  private async change(delta: number, checkLimit: boolean) {
    await this.db.transaction(async em => {
      const [row]: Array<{ value: string }> = await em.query("SELECT value FROM system_settings WITH(UPDLOCK,HOLDLOCK) WHERE settingKey='ai.shopaikey.spend'");
      const used = row ? (/^\d+$/.test(row.value) ? Number(row.value) : NaN) : 0;
      const next = used + delta;
      if (!Number.isSafeInteger(used) || !Number.isSafeInteger(next) || next < 0 || (checkLimit && next > this.limit)) {
        throw new AiGatewayBudgetError();
      }
      if (row) await em.query("UPDATE system_settings SET value=@0,updatedAt=SYSUTCDATETIME() WHERE settingKey='ai.shopaikey.spend'", [String(next)]);
      else await em.query("INSERT INTO system_settings(settingKey,value,description) VALUES('ai.shopaikey.spend',@0,N'ShopAIKey estimated spend and open reservations in microcredits.')", [String(next)]);
    });
  }
}
