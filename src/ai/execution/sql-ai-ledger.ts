import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { createHash, randomUUID } from 'node:crypto';
import { AiGatewayBudgetError, AiRunInterruptedError } from '../ai-errors';
import type { AiExecutionEnvelope, AiLedgerPort, AttemptDescriptor, AttemptQuote, AttemptReservation, UsageReceipt } from './execution-contracts';

interface RootRow { id: string; actorId: string | null; contextHash: string; policyVersion:string;metadataJson:string;generation: number; status: string; attemptsUsed: number;stepsUsed:number;toolsUsed:number; heldTokens: string; actualTokens: string; heldMicros: string; actualMicros: string; deadlineAt: Date; cancelRequestedAt: Date | null }
interface AttemptRow { id: string; reservationId: string; executionId: string; generation: number;provider:string;requestedModel:string;phase:string;unit:string;rateCardVersion:string; quoteInput: string; quoteOutput: string; quoteMicros: string; status: string; receiptHash: string | null; actualInput:string|null;actualOutput:string|null;actualMicros: string | null }
const digest = (x: string) => createHash('sha256').update(x).digest('hex');
const amount = (x: unknown) => { const v = String(x); if (!/^\d{1,18}$/.test(v)) throw new AiGatewayBudgetError(); return BigInt(v); };
const validUuid = (x: string) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(x);
const sameId = (a: string | null, b: string | null) => a?.toLowerCase() === b?.toLowerCase();
@Injectable()
export class SqlAiLedger implements AiLedgerPort {
  constructor(private readonly db: DataSource, private readonly config: ConfigService) {}
  async open(root: AiExecutionEnvelope): Promise<void> {
    if (!root.actorId || !validUuid(root.actorId)) throw new AiGatewayBudgetError();
    if (root.mode === 'enforce' && this.config.get<string>('AI_EXECUTION_CUTOVER_ACK') !== 'true') throw new AiGatewayBudgetError();
    await this.db.transaction(async em => {
      const [old]: RootRow[] = await em.query('SELECT * FROM ai_executions WITH(UPDLOCK,HOLDLOCK) WHERE id=@0', [root.executionId]);
      if (old) {
        if (!sameId(old.actorId,root.actorId) || old.contextHash !== root.contextHash || old.policyVersion!==root.policyVersion) throw new AiRunInterruptedError();
        const metadata=JSON.parse(old.metadataJson) as {limits:AiExecutionEnvelope['limits'];capabilities:AiExecutionEnvelope['capabilities']};
        if(metadata.capabilities.rateCardVersion!==root.capabilities.rateCardVersion||metadata.capabilities.rateCardHash!==root.capabilities.rateCardHash)throw new AiRunInterruptedError();
        root.limits=Object.freeze(metadata.limits);root.capabilities=Object.freeze(metadata.capabilities);
        const [unresolved]:Array<{n:number}>=await em.query("SELECT COUNT(*) n FROM ai_execution_attempts WHERE executionId=@0 AND status IN('dispatched','unknown')",[root.executionId]);
        if(unresolved.n)throw new AiRunInterruptedError(); // do not replay a paid outcome that is unknown after a process restart
        root.deadline = new Date(old.deadlineAt).toISOString(); root.leaseGeneration = old.generation;
        root.counters.attempts = old.attemptsUsed;root.counters.steps=old.stepsUsed;root.counters.tools=old.toolsUsed; root.counters.heldTokens = Number(old.heldTokens); root.counters.actualTokens = Number(old.actualTokens); this.active(old,root.leaseGeneration);return;
      }
      const metadata = JSON.stringify({ limits: root.limits, capabilities: root.capabilities, correlation: root.correlation, strategy: root.strategy, resourceVersion: root.resourceVersion });
      await em.query(`INSERT INTO ai_executions(id,actorId,featureId,resourceType,resourceId,contextHash,promptVersion,policyVersion,metadataJson,deadlineAt)
        VALUES(@0,@1,@2,@3,@4,@5,@6,@7,@8,@9)`, [root.executionId,root.actorId,root.featureId,root.resourceType,root.resourceId,root.contextHash,root.promptVersion,root.policyVersion,metadata,new Date(root.deadline)]);
    });
  }
  private async root(em: EntityManager, id: string): Promise<RootRow> {
    const [row]: RootRow[] = await em.query('SELECT * FROM ai_executions WITH(UPDLOCK,HOLDLOCK) WHERE id=@0', [id]);
    if (!row) throw new AiRunInterruptedError(); return row;
  }
  private active(row: RootRow, generation: number): void {
    if (row.generation !== generation || row.cancelRequestedAt || !['active','validated'].includes(row.status) || new Date(row.deadlineAt).getTime() <= Date.now()) throw new AiRunInterruptedError();
  }
  async assertActive(root: AiExecutionEnvelope): Promise<void> {
    const [row]: RootRow[] = await this.db.query('SELECT * FROM ai_executions WHERE id=@0 AND actorId=@1',[root.executionId,root.actorId]);
    if (!row) throw new AiRunInterruptedError(); this.active(row, root.leaseGeneration);
    if(root.agentRunId&&root.agentLeaseOwner)await this.agentLease(this.db.manager,root.agentRunId,root.agentLeaseOwner,root.executionId,false);
  }
  private async agentLease(em:EntityManager,id:string,owner:string,executionId:string,lock=true):Promise<void>{
    const rows:unknown[]=await em.query(`SELECT id FROM agent_runs ${lock?'WITH(UPDLOCK,HOLDLOCK)':''} WHERE id=@0 AND executionId=@1 AND leaseOwner=@2 AND status='running' AND leaseExpiresAt>SYSUTCDATETIME() AND deadlineAt>SYSUTCDATETIME()`,[id,executionId,owner]);
    if(rows.length!==1)throw new AiRunInterruptedError();
  }
  async consume(root:AiExecutionEnvelope,kind:'step'|'tool'):Promise<number>{
    return this.db.transaction(async em=>{
      if(root.agentRunId&&root.agentLeaseOwner)await this.agentLease(em,root.agentRunId,root.agentLeaseOwner,root.executionId);
      const row=await this.root(em,root.executionId);this.active(row,root.leaseGeneration);
      const column=kind==='step'?'stepsUsed':'toolsUsed',limit=kind==='step'?root.limits.maximumSteps:root.limits.maximumToolCalls;
      if(row[column]>=limit)throw new AiGatewayBudgetError();
      await em.query(`UPDATE ai_executions SET ${column}=${column}+1,updatedAt=SYSUTCDATETIME() WHERE id=@0`,[root.executionId]);
      return row[column]+1;
    });
  }
  private accounts(root: AiExecutionEnvelope): Array<{id: string; scope: string; limit: string}> {
    const window = new Date().toISOString().slice(0,10), unit = root.capabilities.creditUnit;
    return [
      {id:digest(`environment:${root.correlation.environment}:${unit}`),scope:'environment',limit:String(this.config.get('AI_EXECUTION_ENV_QUOTA_MICROS',root.limits.estimatedCostBudget))},
      {id:digest(`actor:${root.actorId?.toLowerCase()}:${unit}:${window}`),scope:'actor-day',limit:String(this.config.get('AI_EXECUTION_ACTOR_QUOTA_MICROS',root.limits.estimatedCostBudget))},
    ].sort((a,b)=>a.id.localeCompare(b.id));
  }
  async reserve(root: AiExecutionEnvelope, descriptor: AttemptDescriptor, quote: AttemptQuote, key: string): Promise<AttemptReservation> {
    if (!validUuid(key)) throw new AiGatewayBudgetError();
    if(!Number.isSafeInteger(quote.inputTokens)||quote.inputTokens<0||!Number.isSafeInteger(quote.outputTokens)||quote.outputTokens<0||quote.creditUnit!==root.capabilities.creditUnit||quote.rateCardVersion!==root.capabilities.rateCardVersion)throw new AiGatewayBudgetError();
    return this.db.transaction(async em => {
      if(root.agentRunId&&root.agentLeaseOwner)await this.agentLease(em,root.agentRunId,root.agentLeaseOwner,root.executionId);
      const row = await this.root(em, root.executionId); this.active(row,root.leaseGeneration);
      // Short transaction-only admission lock also protects creation of missing account ranges on fresh SQL indexes.
      const [admission]:Array<{result:number}>=await em.query("DECLARE @r int; EXEC @r=sys.sp_getapplock @Resource=N'vintern-ai-admission-v1',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=5000; SELECT @r result");
      if(admission.result<0)throw new AiGatewayBudgetError();
      const accounts = this.accounts(root), cost=amount(quote.costMicros), tokens=BigInt(quote.inputTokens+quote.outputTokens);
      for (const account of accounts) {
        const [existing]: Array<{heldMicros:string;spentMicros:string;legacyHoldMicros:string;limitMicros:string}> = await em.query('SELECT * FROM ai_budget_accounts WITH(UPDLOCK,HOLDLOCK) WHERE id=@0',[account.id]);
        if (!existing) {
          let legacy='0';
          if(account.scope==='environment'&&quote.creditUnit==='gateway_microcredit') {
            const [old]:Array<{value:string}>=await em.query("SELECT value FROM system_settings WITH(UPDLOCK,HOLDLOCK) WHERE settingKey='ai.shopaikey.spend'");
            if(old)legacy=amount(old.value).toString();
          }
          await em.query('INSERT INTO ai_budget_accounts(id,scope,unit,limitMicros,legacyHoldMicros,windowStart) VALUES(@0,@1,@2,@3,@4,@5)',[account.id,account.scope,quote.creditUnit,amount(account.limit).toString(),legacy,new Date(root.deadline.slice(0,10))]);
        }
      }
      const [old]: AttemptRow[] = await em.query('SELECT * FROM ai_execution_attempts WITH(UPDLOCK,HOLDLOCK) WHERE executionId=@0 AND operationKey=@1',[root.executionId,key]);
      if(old){if(old.provider!==descriptor.provider||old.requestedModel!==descriptor.model||old.phase!==descriptor.phase||old.unit!==quote.creditUnit||old.rateCardVersion!==quote.rateCardVersion||amount(old.quoteMicros)!==cost||amount(old.quoteInput)!==BigInt(quote.inputTokens)||amount(old.quoteOutput)!==BigInt(quote.outputTokens))throw new AiRunInterruptedError();return {attemptId:old.id.toLowerCase(),reservationId:old.reservationId.toLowerCase(),generation:old.generation,executionId:root.executionId,quote,agentRunId:root.agentRunId,agentLeaseOwner:root.agentLeaseOwner};}
      if (root.mode==='enforce') {
        if(row.attemptsUsed>=root.limits.maximumAttempts||amount(row.heldTokens)+amount(row.actualTokens)+tokens>BigInt(root.limits.maximumTotalTokens)||amount(row.heldMicros)+amount(row.actualMicros)+cost>amount(root.limits.estimatedCostBudget))throw new AiGatewayBudgetError();
        for(const account of accounts){
          const [a]:Array<{heldMicros:string;spentMicros:string;legacyHoldMicros:string;limitMicros:string}>=await em.query('SELECT * FROM ai_budget_accounts WHERE id=@0',[account.id]);
          if(amount(a.heldMicros)+amount(a.spentMicros)+amount(a.legacyHoldMicros)+cost>amount(a.limitMicros))throw new AiGatewayBudgetError();
        }
        const [count]:Array<{n:number}>=await em.query("SELECT COUNT(*) n FROM ai_execution_attempts a INNER JOIN ai_executions e ON e.id=a.executionId WHERE a.status IN('reserved','dispatched') AND e.deadlineAt>SYSUTCDATETIME() AND e.cancelRequestedAt IS NULL");
        if(count.n>=root.limits.maximumConcurrent)throw new AiGatewayBudgetError();
      }
      const id=randomUUID(),reservationId=randomUUID();
      await em.query(`INSERT INTO ai_execution_attempts(id,reservationId,executionId,operationKey,ordinal,generation,provider,requestedModel,phase,quoteInput,quoteOutput,quoteMicros,unit,rateCardVersion)
        VALUES(@0,@1,@2,@3,@4,@5,@6,@7,@8,@9,@10,@11,@12,@13)`,[id,reservationId,root.executionId,key,row.attemptsUsed+1,row.generation,descriptor.provider,descriptor.model,descriptor.phase,quote.inputTokens,quote.outputTokens,quote.costMicros,quote.creditUnit,quote.rateCardVersion]);
      for(const a of accounts){await em.query('INSERT INTO ai_budget_allocations(attemptId,accountId) VALUES(@0,@1)',[id,a.id]);await em.query('UPDATE ai_budget_accounts SET heldMicros=heldMicros+@1 WHERE id=@0',[a.id,cost.toString()]);}
      await em.query('UPDATE ai_executions SET attemptsUsed=attemptsUsed+1,heldTokens=heldTokens+@1,heldMicros=heldMicros+@2,updatedAt=SYSUTCDATETIME() WHERE id=@0',[root.executionId,tokens.toString(),cost.toString()]);
      return {attemptId:id,reservationId,generation:row.generation,executionId:root.executionId,quote,agentRunId:root.agentRunId,agentLeaseOwner:root.agentLeaseOwner};
    });
  }
  private async locked<T>(permit: AttemptReservation, operation:(em:EntityManager,row:AttemptRow,accounts:string[])=>Promise<T>,validateLease=false):Promise<T>{
    return this.db.transaction(async em=>{
      if(validateLease&&permit.agentRunId&&permit.agentLeaseOwner)await this.agentLease(em,permit.agentRunId,permit.agentLeaseOwner,permit.executionId);
      await this.root(em,permit.executionId);
      const links:Array<{accountId:string}>=await em.query('SELECT accountId FROM ai_budget_allocations WHERE attemptId=@0 ORDER BY accountId',[permit.attemptId]);
      for(const a of links)await em.query('SELECT id FROM ai_budget_accounts WITH(UPDLOCK,HOLDLOCK) WHERE id=@0',[a.accountId]);
      const [row]:AttemptRow[]=await em.query('SELECT * FROM ai_execution_attempts WITH(UPDLOCK,HOLDLOCK) WHERE id=@0 AND executionId=@1 AND reservationId=@2',[permit.attemptId,permit.executionId,permit.reservationId]);
      if(!row||row.generation!==permit.generation)throw new AiRunInterruptedError();
      return operation(em,row,links.map(a=>a.accountId));
    });
  }
  async dispatch(permit:AttemptReservation):Promise<void>{
    await this.locked(permit,async(em,row)=>{
      const root=await this.root(em,permit.executionId);this.active(root,permit.generation);
      if(row.status!=='reserved')throw new AiRunInterruptedError();
      await em.query("UPDATE ai_execution_attempts SET status='dispatched',dispatchedAt=SYSUTCDATETIME() WHERE id=@0",[row.id]);
    },true);
  }
  async unknown(permit:AttemptReservation,code:string):Promise<void>{
    if(!/^[A-Z_]{1,64}$/.test(code))throw new AiGatewayBudgetError();
    await this.locked(permit,async(em,row)=>{if(['reserved','dispatched'].includes(row.status))await em.query("UPDATE ai_execution_attempts SET status='unknown',safeCode=@1,updatedAt=SYSUTCDATETIME() WHERE id=@0",[row.id,code]);});
  }
  async settle(permit:AttemptReservation,receipt:UsageReceipt,fingerprint:string):Promise<void>{
    if(!/^[a-f0-9]{64}$/.test(fingerprint))throw new AiGatewayBudgetError();
    const conflict = await this.locked(permit,async(em,row,accounts)=>{
      if(row.receiptHash===fingerprint)return false;
      if(row.receiptHash||row.status==='released'||row.status==='settled'){
        const [version]:Array<{n:number}>=await em.query('SELECT COALESCE(MAX(version),0)+1 n FROM ai_budget_settlements WHERE attemptId=@0',[row.id]);
        await em.query("INSERT INTO ai_budget_settlements(id,attemptId,version,receiptHash,kind,deltaMicros,reasonCode) VALUES(@0,@1,@2,@3,'receipt_conflict',0,'AI_RECEIPT_CONFLICT')",[randomUUID(),row.id,version.n,fingerprint]);
        return true;
      }
      const input=amount(receipt.inputTokens),output=amount(receipt.billedOutputTokens??receipt.outputTokens);
      // Unknown cost keeps its complete monetary hold, while actual token usage is still recorded.
      const heldTokens=row.actualInput==null?amount(row.quoteInput)+amount(row.quoteOutput):0n;
      const priorTokens=row.actualInput==null?0n:amount(row.actualInput)+amount(row.actualOutput);
      const tokenDelta=input+output-priorTokens;
      if(receipt.costMicros==null){
        await em.query('UPDATE ai_executions SET heldTokens=heldTokens-@1,actualTokens=actualTokens+@2 WHERE id=@0',[permit.executionId,heldTokens.toString(),tokenDelta.toString()]);
        await em.query("UPDATE ai_execution_attempts SET actualInput=@1,actualOutput=@2,status='unknown',safeCode='AI_BILLING_UNKNOWN',updatedAt=SYSUTCDATETIME() WHERE id=@0",[row.id,input.toString(),output.toString()]);return false;}
      const cost=amount(receipt.costMicros),quote=amount(row.quoteMicros);
      for(const account of accounts)await em.query('UPDATE ai_budget_accounts SET heldMicros=heldMicros-@1,spentMicros=spentMicros+@2 WHERE id=@0',[account,quote.toString(),cost.toString()]);
      await em.query('UPDATE ai_executions SET heldTokens=heldTokens-@1,actualTokens=actualTokens+@2,heldMicros=heldMicros-@3,actualMicros=actualMicros+@4 WHERE id=@0',[permit.executionId,heldTokens.toString(),tokenDelta.toString(),quote.toString(),cost.toString()]);
      await em.query("UPDATE ai_execution_attempts SET actualInput=@1,actualOutput=@2,actualMicros=@3,actualModel=@4,receiptHash=@5,status='settled',settledAt=SYSUTCDATETIME() WHERE id=@0",[row.id,input.toString(),output.toString(),cost.toString(),receipt.actualModel?.slice(0,128)??null,fingerprint]);
      await em.query("INSERT INTO ai_budget_settlements(id,attemptId,version,receiptHash,kind,deltaMicros) VALUES(@0,@1,1,@2,'provider_report',@3)",[randomUUID(),row.id,fingerprint,(cost-quote).toString()]);
      return false;
    });
    if(conflict)throw new AiRunInterruptedError();
  }
  /** Only caller proof of non-dispatch permits this path; no timer/refusal/unknown refund API. */
  async release(permit:AttemptReservation):Promise<void>{
    await this.locked(permit,async(em,row,accounts)=>{
      if(row.status==='released')return;if(!['reserved','dispatched'].includes(row.status))throw new AiRunInterruptedError();
      for(const a of accounts)await em.query('UPDATE ai_budget_accounts SET heldMicros=heldMicros-@1 WHERE id=@0',[a,row.quoteMicros]);
      await em.query('UPDATE ai_executions SET heldTokens=heldTokens-@1,heldMicros=heldMicros-@2 WHERE id=@0',[permit.executionId,(amount(row.quoteInput)+amount(row.quoteOutput)).toString(),row.quoteMicros]);
      await em.query("UPDATE ai_execution_attempts SET status='released',safeCode='NOT_DISPATCHED',updatedAt=SYSUTCDATETIME() WHERE id=@0",[row.id]);
    });
  }
  async cancel(actorId:string,executionId:string):Promise<void>{
    const [mapped]:Array<{executionId:string|null}>=await this.db.query('SELECT executionId FROM agent_runs WHERE id=@0 AND actorId=@1',[executionId,actorId]);
    const id=mapped?.executionId??executionId;
    await this.db.transaction(async em=>{const row=await this.root(em,id);if(!sameId(row.actorId,actorId))throw new AiRunInterruptedError();if(row.status==='committed')return;await em.query("UPDATE ai_executions SET cancelRequestedAt=COALESCE(cancelRequestedAt,SYSUTCDATETIME()),status='cancelled',generation=generation+1 WHERE id=@0 AND status<>'cancelled'",[id]);});
  }
  async bind(root:AiExecutionEnvelope,agentRunId:string):Promise<void>{
    if(!validUuid(agentRunId))throw new AiRunInterruptedError();
    const prior=await this.db.transaction(async em=>{
      const [agent]:Array<{actorId:string;executionId:string|null}>=await em.query('SELECT actorId,executionId FROM agent_runs WITH(UPDLOCK,HOLDLOCK) WHERE id=@0',[agentRunId]);
      if(!agent||!sameId(agent.actorId,root.actorId))throw new AiRunInterruptedError();
      if(!agent.executionId)await em.query('UPDATE agent_runs SET executionId=@1 WHERE id=@0',[agentRunId,root.executionId]);
      return agent.executionId;
    });
    if(prior&&!sameId(prior,root.executionId)){root.executionId=prior.toLowerCase();root.workflowId=root.executionId;root.budgetRootId=root.executionId;root.requestId=root.executionId;await this.open(root);}
    await this.db.query('UPDATE ai_executions SET deadlineAt=CASE WHEN deadlineAt>@1 THEN @1 ELSE deadlineAt END WHERE id=@0',[root.executionId,new Date(root.deadline)]);
  }
  /** Called only through an admin-authorized accounting service. Evidence is an opaque reviewed receipt hash, never raw invoice/PII. */
  async reconcile(permit:AttemptReservation,actualMicros:string,evidenceHash:string,actorId:string):Promise<void>{
    if(!validUuid(actorId)||!/^[a-f0-9]{64}$/.test(evidenceHash))throw new AiGatewayBudgetError();const actual=amount(actualMicros);
    await this.locked(permit,async(em,row,accounts)=>{
      const fingerprint=digest(`invoice:${evidenceHash}:${actual}`);
      const duplicate=await em.query("SELECT id FROM ai_budget_settlements WHERE attemptId=@0 AND kind='invoice_reconciled' AND receiptHash=@1",[row.id,fingerprint]);if(duplicate.length)return;
      if(row.status==='released')throw new AiRunInterruptedError();
      const prior=row.actualMicros==null?0n:amount(row.actualMicros),held=row.actualMicros==null?amount(row.quoteMicros):0n,delta=actual-prior;
      for(const a of accounts)await em.query('UPDATE ai_budget_accounts SET heldMicros=heldMicros-@1,spentMicros=spentMicros+@2 WHERE id=@0',[a,held.toString(),delta.toString()]);
      await em.query('UPDATE ai_executions SET heldMicros=heldMicros-@1,actualMicros=actualMicros+@2 WHERE id=@0',[permit.executionId,held.toString(),delta.toString()]);
      const [version]:Array<{n:number}>=await em.query('SELECT COALESCE(MAX(version),0)+1 n FROM ai_budget_settlements WHERE attemptId=@0',[row.id]);
      await em.query("INSERT INTO ai_budget_settlements(id,attemptId,version,receiptHash,kind,deltaMicros,reasonCode,evidenceHash,actorId) VALUES(@0,@1,@2,@3,'invoice_reconciled',@4,'REVIEWED_PROVIDER_EVIDENCE',@5,@6)",[randomUUID(),row.id,version.n,fingerprint,delta.toString(),evidenceHash,actorId]);
      await em.query("UPDATE ai_execution_attempts SET actualMicros=@1,status='settled',settledAt=SYSUTCDATETIME() WHERE id=@0",[row.id,actual.toString()]);
    });
  }
}
