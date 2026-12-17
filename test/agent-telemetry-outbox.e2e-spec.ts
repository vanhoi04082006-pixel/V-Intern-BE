import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { User } from '../src/users/entities/user.entity';
import { AgentStateStore } from '../src/agents/runtime/agent-state.store';
import { SafeAgentEventOutbox } from '../src/agents/telemetry/safe-agent-event.outbox';
import { DomainWorkers } from '../src/operations/domain-workers.service';
import { DomainWorkerOperations } from '../src/operations/domain-worker-operations.service';
import { PermissionsService } from '../src/rbac/permissions.service';
import { UserRole } from '../src/rbac/entities/user-role.entity';
import { GroupMember } from '../src/groups/entities/group-member.entity';
import { GroupRole } from '../src/groups/entities/group-role.entity';
import { Role } from '../src/rbac/entities/role.entity';
import { RolePermission } from '../src/rbac/entities/role-permission.entity';
import { Permission } from '../src/rbac/entities/permission.entity';
import { ensureRbac } from '../src/bootstrap/ensure-rbac';

describe('SQL safe telemetry delivery contract on disposable synthetic data', () => {
  let db:DataSource,state:AgentStateStore,outbox:SafeAgentEventOutbox,actor:string;
  beforeAll(async()=>{
    const name=process.env.E2E_DB_NAME??'';
    if(!/^VIntern_E2E_CI_\d+_\d+$/.test(name)||process.env.DB_HOST!=='127.0.0.1'||source.options.type!=='mssql')throw Error('Isolated SQL fixture required.');
    db=new DataSource({...source.options,database:name,synchronize:false,logging:false});await db.initialize();await db.runMigrations({transaction:'all'});
    await ensureRbac(db);actor=randomUUID();await db.getRepository(User).insert({id:actor,email:`${actor}@fixture.test`,username:actor,displayName:'Synthetic telemetry',passwordHash:'not-a-login-hash',status:'active'});
    await db.query("INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code='admin'",[actor]);
    state=new AgentStateStore(db);outbox=new SafeAgentEventOutbox(state,new ConfigService({AGENT_LANGSMITH_ENABLED:'true',LANGSMITH_API_KEY:'synthetic-not-dispatched',LANGSMITH_ENVIRONMENT:'test',LANGSMITH_PROJECT_TEST:'vintern-test-outbox',LANGSMITH_ENDPOINT:'https://api.smith.langchain.com',LANGSMITH_SAMPLE_RATE:1}));
  },120000);
  afterAll(async()=>{if(db?.isInitialized)await db.destroy();});
  const create=()=>state.create({actorId:actor,requestId:randomUUID(),agentId:'cv-analyst',agentVersion:'1',promptVersion:'business-cv-analyst-v1',policyVersion:'business-agent-v1',input:{fixture:true}});

  it('persists safe metadata atomically and claims only the earliest unsent event per run',async()=>{
    const run=await create();
    await outbox.record(run.id,'started',{prompt:'PRIVATE-CANARY',actorId:'PRIVATE-CANARY'});
    await outbox.record(run.id,'model',{inputTokens:10,model:'gemini-2.5-flash',answer:'PRIVATE-CANARY'});
    const rows=await db.query('SELECT * FROM agent_events WHERE runId=@0 ORDER BY exportSequence',[run.id]);
    expect(rows).toHaveLength(2);expect(JSON.stringify(rows)).not.toContain('PRIVATE-CANARY');
    expect(rows.map((row:{exportSequence:number})=>row.exportSequence)).toEqual([1,2]);
    const first=(await outbox.claim()).filter(row=>row.runId===run.id.toLowerCase());
    expect(first).toHaveLength(1);expect(first[0].sequence).toBe(1);
    expect(first[0].rootCreatedAt.toISOString()).toBe(new Date(run.createdAt).toISOString());
    expect((await outbox.claim()).filter(row=>row.runId===run.id.toLowerCase())).toHaveLength(0);
    expect(await outbox.ack(first[0])).toBe(true);
    const next=(await outbox.claim()).filter(row=>row.runId===run.id.toLowerCase());expect(next).toHaveLength(1);expect(next[0].sequence).toBe(2);expect(next[0].rootExported).toBe(true);
    expect(await outbox.ack(next[0])).toBe(true);
  });

  it('reclaims expired leases with a new generation and rejects the stale acknowledgement',async()=>{
    const run=await create();await outbox.record(run.id,'started',{});
    const old=(await outbox.claim()).find(row=>row.runId===run.id.toLowerCase())!;expect(old).toBeDefined();
    await db.query('UPDATE agent_events SET exportLeaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0',[old.id]);
    expect(await outbox.ack(old)).toBe(false);
    expect(await outbox.retry(old,'HTTP_500')).toBe(false);
    await outbox.release(old);
    expect((await db.query('SELECT exportStatus,exportGeneration FROM agent_events WHERE id=@0',[old.id]))[0]).toMatchObject({exportStatus:'leased',exportGeneration:old.generation});
    const current=(await outbox.claim()).find(row=>row.id===old.id)!;expect(current.generation).toBe(old.generation+1);
    expect(await outbox.ack(old)).toBe(false);expect(await outbox.ack(current)).toBe(true);
  });

  it('keeps an exhausted parent and its descendants from being exported out of order',async()=>{
    const run=await create();await outbox.record(run.id,'started',{});await outbox.record(run.id,'model',{});
    const first=(await outbox.claim()).find(row=>row.runId===run.id.toLowerCase())!;
    await db.query('UPDATE agent_events SET exportAttempts=8 WHERE id=@0',[first.id]);
    await outbox.retry({...first,attempts:8},'HTTP_500');
    expect((await outbox.claim()).filter(row=>row.runId===run.id.toLowerCase())).toHaveLength(0);
    const [dead]=await db.query('SELECT exportStatus FROM agent_events WHERE id=@0',[first.id]);expect(dead.exportStatus).toBe('dead');
  });
  it('terminates exhausted crash-recovery leases instead of dispatching a ninth attempt',async()=>{
    const run=await create();await outbox.record(run.id,'started',{});await outbox.record(run.id,'model',{});
    const first=(await outbox.claim()).find(row=>row.runId===run.id.toLowerCase())!;expect(first).toBeDefined();
    await db.query('UPDATE agent_events SET exportAttempts=8,exportLeaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0',[first.id]);
    expect((await outbox.claim()).filter(row=>row.runId===run.id.toLowerCase())).toHaveLength(0);
    expect((await db.query('SELECT exportStatus,exportAttempts,exportErrorCode FROM agent_events WHERE id=@0',[first.id]))[0]).toMatchObject({exportStatus:'dead',exportAttempts:8,exportErrorCode:'EXPORT_RETRY_EXHAUSTED'});
  });
  it('keeps recording while export is paused, preserves pause after restart and admits exactly one lease after resume',async()=>{
    const permissions=new PermissionsService(db.getRepository(UserRole),db.getRepository(GroupMember),db.getRepository(GroupRole),db.getRepository(Role),db.getRepository(RolePermission),db.getRepository(Permission));
    const operations=new DomainWorkerOperations(db,permissions),requestId=randomUUID(),pause={action:'pause',queue:'telemetry_export',version:0,requestId};
    await operations.command(actor,pause);await operations.command(actor,pause);
    const run=await create();await outbox.record(run.id,'started',{});
    expect((await outbox.claim()).filter(row=>row.runId===run.id.toLowerCase())).toHaveLength(0);
    const controls=new DomainWorkers(db,new ConfigService({NODE_ENV:'test'}));
    const replacement=new SafeAgentEventOutbox(state,new ConfigService({NODE_ENV:'test',AGENT_LANGSMITH_ENABLED:'true',LANGSMITH_API_KEY:'synthetic-not-dispatched',LANGSMITH_ENVIRONMENT:'test',LANGSMITH_PROJECT_TEST:'vintern-test-outbox',LANGSMITH_ENDPOINT:'https://api.smith.langchain.com'}),controls);
    expect(await replacement.claim()).toEqual([]);
    expect((await db.query('SELECT exportStatus,exportAttempts FROM agent_events WHERE runId=@0',[run.id]))[0]).toMatchObject({exportStatus:'pending',exportAttempts:0});
    await operations.command(actor,{action:'resume',queue:'telemetry_export',version:1,requestId:randomUUID()});
    const claims=(await Promise.all([outbox.claim(),replacement.claim()])).flat().filter(row=>row.runId===run.id.toLowerCase());
    expect(claims).toHaveLength(1);expect(await outbox.ack(claims[0])).toBe(true);
    expect((await db.query('SELECT COUNT(*) n FROM domain_worker_commands WHERE requestId=@0',[requestId]))[0].n).toBe(1);
    expect((await db.query("SELECT COUNT(*) n FROM audit_logs WHERE action='domain.worker.control' AND targetId='telemetry_export'"))[0].n).toBe(2);
  });
});
