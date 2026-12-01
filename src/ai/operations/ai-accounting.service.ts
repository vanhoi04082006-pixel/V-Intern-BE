import {BadRequestException,ForbiddenException,Injectable,NotFoundException} from '@nestjs/common';
import {ConfigService} from '@nestjs/config';
import {DataSource} from 'typeorm';
import {z} from 'zod';
import {PermissionsService} from '../../rbac/permissions.service';
import {SqlAiLedger} from '../execution/sql-ai-ledger';
const reconciliation=z.object({attemptId:z.string().uuid(),actualMicros:z.string().regex(/^\d{1,18}$/),evidenceHash:z.string().regex(/^[a-f0-9]{64}$/),reasonCode:z.literal('REVIEWED_PROVIDER_EVIDENCE')}).strict();
/** Accounting authority is an authenticated operator, never an LLM/tool argument. */
@Injectable()
export class AiAccountingService{
 constructor(private readonly db:DataSource,private readonly permissions:PermissionsService,private readonly config:ConfigService,private readonly ledger:SqlAiLedger){}
 private async authorize(actor:string){
  if(!await this.permissions.hasRole(actor,'admin')||this.config.get<string>('AI_EXECUTION_RECONCILIATION_ENABLED')!=='true'||this.config.get<string>('AI_EXECUTION_MODE')!=='enforce')throw new ForbiddenException('Reviewed AI accounting is disabled or unavailable to this actor.');
 }
 async unknown(actor:string){
  await this.authorize(actor);
  return this.db.query("SELECT TOP(50) id attemptId,reservationId,executionId,provider,requestedModel,unit,rateCardVersion,quoteMicros,actualMicros,createdAt FROM ai_execution_attempts WHERE status='unknown' ORDER BY createdAt,id");
 }
 async reconcile(actor:string,raw:unknown){
  await this.authorize(actor);const parsed=reconciliation.safeParse(raw);if(!parsed.success)throw new BadRequestException('Invalid reviewed accounting receipt.');
  const [row]:Array<{id:string;reservationId:string;executionId:string;generation:number;quoteInput:string;quoteOutput:string;quoteMicros:string;unit:string;rateCardVersion:string}>=await this.db.query('SELECT * FROM ai_execution_attempts WHERE id=@0',[parsed.data.attemptId]);
  if(!row)throw new NotFoundException('AI attempt not found.');
  await this.ledger.reconcile({attemptId:row.id,reservationId:row.reservationId,executionId:row.executionId,generation:row.generation,quote:{inputTokens:Number(row.quoteInput),outputTokens:Number(row.quoteOutput),costMicros:String(row.quoteMicros),creditUnit:row.unit,rateCardVersion:row.rateCardVersion}},parsed.data.actualMicros,parsed.data.evidenceHash,actor);
  return {attemptId:row.id,status:'reconciled',unit:row.unit,actualMicros:parsed.data.actualMicros,evidenceMeaning:'Operator-reviewed evidence hash; no external invoice verification is claimed.'};
 }
}
