import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { AiExecutionService } from '../src/ai/execution/ai-execution.service';
import { SqlAiLedger } from '../src/ai/execution/sql-ai-ledger';
import type { AiExecutionEnvelope, AttemptReservation } from '../src/ai/execution/execution-contracts';

describe('SQL2019 unified budget ledger on disposable data only',()=>{
  let db:DataSource,ledger:SqlAiLedger,service:AiExecutionService;
  const actor=randomUUID(),descriptor={provider:'fixture',model:'fixture-model',phase:'initial' as const};
  const config=new ConfigService({NODE_ENV:'ledger-qualification',AI_EXECUTION_MODE:'enforce',AI_EXECUTION_CUTOVER_ACK:'true',AI_EXECUTION_MAX_COST_MICROS:'500',AI_EXECUTION_ENV_QUOTA_MICROS:'500',AI_EXECUTION_ACTOR_QUOTA_MICROS:'500',AI_EXECUTION_RATE_CARD_JSON:JSON.stringify({version:'synthetic-v1',unit:'operator_credit',rates:{'fixture:fixture-model':{inputMicrosPerMillion:'1',outputMicrosPerMillion:'1'}}})});
  const root=async()=>service.prepare({feature:'ledger.fixture',userId:actor,resourceType:'fixture',resourceId:randomUUID(),promptVersion:'fixture-v1',request:{task:'fixture',systemPrompt:'Synthetic.',input:{},schemaName:'fixture',validate:x=>x}});
  const quote=(cost:string)=>({inputTokens:10,outputTokens:10,costMicros:cost,creditUnit:'operator_credit',rateCardVersion:'synthetic-v1'});
  beforeAll(async()=>{
    const name=process.env.E2E_DB_NAME??'';
    if(!/^VIntern_E2E_CI_\d+_\d+$/.test(name)||process.env.DB_HOST!=='127.0.0.1'||source.options.type!=='mssql')throw Error('Isolated SQL fixture required.');
    db=new DataSource({...source.options,database:name,synchronize:false,logging:false});await db.initialize();await db.runMigrations({transaction:'all'});
    ledger=new SqlAiLedger(db,config);service=new AiExecutionService(config,ledger);
  },120000);
  afterAll(async()=>{if(db?.isInitialized)await db.destroy();});
  let first:AttemptReservation,firstRoot:AiExecutionEnvelope;
  it('persists graph steps and tools atomically across workers and restarts',async()=>{
    const execution=await root();execution.limits=Object.freeze({...execution.limits,maximumSteps:1,maximumToolCalls:1});
    const results=await Promise.allSettled([ledger.consume(execution,'step'),ledger.consume(execution,'step')]);
    expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
    await ledger.consume(execution,'tool');await expect(ledger.consume(execution,'tool')).rejects.toMatchObject({code:'AI_PROVIDER_BUDGET'});
    const [saved]=await db.query('SELECT stepsUsed,toolsUsed FROM ai_executions WHERE id=@0',[execution.executionId]);expect(saved).toMatchObject({stepsUsed:1,toolsUsed:1});
  });
  it('serializes account admission across concurrent roots and returns the same reservation on idempotent reserve',async()=>{
    const a=await root(),b=await root(),keyA=randomUUID(),keyB=randomUUID();
    const results=await Promise.allSettled([ledger.reserve(a,descriptor,quote('400'),keyA),ledger.reserve(b,descriptor,quote('400'),keyB)]);
    expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
    const winner=results[0].status==='fulfilled'?0:1;first=(results[winner] as PromiseFulfilledResult<AttemptReservation>).value;firstRoot=winner===0?a:b;
    expect((await ledger.reserve(firstRoot,descriptor,quote('400'),winner===0?keyA:keyB)).attemptId).toBe(first.attemptId);
    expect((await db.query('SELECT COUNT(*) n FROM ai_execution_attempts WHERE executionId=@0',[firstRoot.executionId]))[0].n).toBe(1);
  });
  it('settles once, journals conflicting receipts and preserves actual overage above quote',async()=>{
    await ledger.dispatch(first);
    const receipt={inputTokens:8,outputTokens:3,costMicros:'450',actualModel:'fixture-model'};
    await Promise.all([ledger.settle(first,receipt,'a'.repeat(64)),ledger.settle(first,receipt,'a'.repeat(64))]);
    const [row]=await db.query('SELECT actualMicros,heldMicros FROM ai_executions WHERE id=@0',[first.executionId]);
    expect(Number(row.actualMicros)).toBe(450);expect(Number(row.heldMicros)).toBe(0);
    await expect(ledger.settle(first,{...receipt,costMicros:'100'},'b'.repeat(64))).rejects.toMatchObject({code:'AI_RUN_INTERRUPTED'});
    expect((await db.query("SELECT COUNT(*) n FROM ai_budget_settlements WHERE kind='receipt_conflict' AND attemptId=@0",[first.attemptId]))[0].n).toBe(1);
  });
  it('holds unknown outcomes after cancellation and reconciles only with audited evidence idempotently',async()=>{
    const pending=await root(),permit=await ledger.reserve(pending,descriptor,quote('20'),randomUUID());await ledger.dispatch(permit);await ledger.unknown(permit,'AI_USAGE_UNKNOWN');
    await ledger.cancel(actor,pending.executionId);
    const next=await root();await expect(ledger.reserve(next,descriptor,quote('40'),randomUUID())).rejects.toMatchObject({code:'AI_PROVIDER_BUDGET'});
    await ledger.reconcile(permit,'10','c'.repeat(64),actor);await ledger.reconcile(permit,'10','c'.repeat(64),actor);
    const [count]=await db.query("SELECT COUNT(*) n FROM ai_budget_settlements WHERE kind='invoice_reconciled' AND attemptId=@0",[permit.attemptId]);expect(count.n).toBe(1);
    const [account]=await db.query("SELECT spentMicros,heldMicros FROM ai_budget_accounts WHERE scope='environment' AND id IN(SELECT accountId FROM ai_budget_allocations WHERE attemptId=@0)",[permit.attemptId]);expect(Number(account.spentMicros)).toBe(460);expect(Number(account.heldMicros)).toBe(0);
  });
});
