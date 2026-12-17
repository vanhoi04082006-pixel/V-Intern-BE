import { randomUUID } from 'crypto';
import { DataSource, type Logger } from 'typeorm';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { emptyCheckpoint } from '@langchain/langgraph-checkpoint';
import source from '../src/database/data-source';
import { User } from '../src/users/entities/user.entity';
import { AgentStateStore, type AgentLease } from '../src/agents/runtime/agent-state.store';
import { SqlAgentCheckpointer } from '../src/agents/runtime/sql-agent-checkpointer';
let db: DataSource, store: AgentStateStore, actor: string;
async function setup() {
  const run = await store.create({ actorId:actor,requestId:randomUUID(),agentId:'knowledge-assistant',agentVersion:'1',promptVersion:'test-v1',policyVersion:'test-v1',input:{question:'Git'} });
  const lease = await store.claim(run.id,30000);
  return {run,lease,config:{configurable:{thread_id:run.id}}};
}
beforeAll(async () => {
  const database = process.env.E2E_DB_NAME ?? '';
  if (!/^VIntern_E2E_(?:G1_\d+|CI_\d+_\d+)$/.test(database)||source.options.type!=='mssql') throw Error('Disposable G1 SQL required.');
  db = new DataSource({...source.options,database,synchronize:false,logging:false});await db.initialize();await db.runMigrations({transaction:'all'});
  actor=randomUUID();await db.getRepository(User).insert({id:actor,email:`${actor}@g1.test`,username:actor,displayName:'G1 checkpoint',passwordHash:'not-a-login-hash',status:'active'});
  store=new AgentStateStore(db);
},120000);
afterAll(async()=>{if(db?.isInitialized)await db.destroy();});
it('keeps checkpoint upsert and tuple retrieval within four SQL statements while retaining the live lease transaction',async()=>{
 const {lease,config}=await setup(),saver=new SqlAgentCheckpointer(store,lease),checkpoint=emptyCheckpoint(),prior=db.logger;let statements=0;
 const logger=Object.create(prior) as Logger;logger.logQuery=()=>{statements++;};db.logger=logger;
 try{
  const saved=await saver.put(config,checkpoint,{source:'input',step:0,parents:{}},{});expect(statements).toBeLessThanOrEqual(4);
  statements=0;const read=await saver.getTuple(saved);expect(statements).toBeLessThanOrEqual(4);expect(read?.checkpoint.id).toBe(checkpoint.id);
 }finally{db.logger=prior;}
});
it('preserves exact parent identity when batching immutable checkpoint conflicts',async()=>{
 const {lease,config}=await setup(),saver=new SqlAgentCheckpointer(store,lease),checkpoint=emptyCheckpoint(),metadata={source:'input' as const,step:0,parents:{}};
 const parent=(id:string)=>({configurable:{...config.configurable,checkpoint_id:id}});
 await saver.put(parent('ParentCase'),checkpoint,metadata,{});
 for(const id of ['parentcase','ParentCase ','DifferentParent'])await expect(saver.put(parent(id),checkpoint,metadata,{})).rejects.toMatchObject({code:'AGENT_CHECKPOINT_CONFLICT'});
 const tuple=await saver.getTuple({configurable:{...config.configurable,checkpoint_id:checkpoint.id}});expect(tuple?.parentConfig?.configurable?.checkpoint_id).toBe('ParentCase');
});
it('resumes a real LangGraph with a new saver without repeating its checkpointed model node',async()=>{
  const {lease,config}=await setup(),calls:string[]=[];
  const state=Annotation.Root({question:Annotation<string>,decision:Annotation<string>,answer:Annotation<string>});
  const build=(binding:AgentLease,paused=false)=>{
    const graph=new StateGraph(state).addNode('model',async()=>{calls.push('model');return{decision:'knowledge_search'};})
      .addNode('tool',async data=>{calls.push('tool');return{answer:`Saved decision: ${data.decision}`};})
      .addEdge(START,'model').addEdge('model','tool').addEdge('tool',END);
    return graph.compile({checkpointer:new SqlAgentCheckpointer(store,binding),...(paused?{interruptAfter:['model' as const]}:{})});
  };
  await build(lease,true).invoke({question:'Git'},config);
  expect(calls).toEqual(['model']);
  const resumed=await build(lease).invoke(null,config);
  expect(calls).toEqual(['model','tool']);expect(resumed.answer).toContain('knowledge_search');
  const saved=await build(lease).getState(config);expect(saved.next).toEqual([]);
});
it('keeps pending writes ordered and treats ordinary repeated writes as idempotent',async()=>{
  const {lease,config}=await setup(),saver=new SqlAgentCheckpointer(store,lease),checkpoint=emptyCheckpoint();
  const saved=await saver.put(config,checkpoint,{source:'input',step:-1,parents:{}},{});
  await saver.putWrites(saved,[['result','second']],'task-b','2');
  await saver.putWrites(saved,[['result','first']],'task-a','1');
  await saver.putWrites(saved,[['result','overwritten?']],'task-a','1');
  const tuple=await new SqlAgentCheckpointer(store,lease).getTuple(saved);
  expect(tuple?.pendingWrites).toEqual([['task-a','result','first'],['task-b','result','second']]);
  const listed=[];for await(const item of saver.list(config,{limit:1}))listed.push(item);
  expect(listed.length).toBe(1);
});
it('refuses a different thread, stale lease, deleted history and corrupted snapshot',async()=>{
  const {lease,config,run}=await setup(),saver=new SqlAgentCheckpointer(store,lease);
  await expect(saver.getTuple({configurable:{thread_id:randomUUID()}})).rejects.toMatchObject({code:'AGENT_CHECKPOINT_SCOPE'});
  const saved=await saver.put(config,emptyCheckpoint(),{source:'input',step:-1,parents:{}},{});
  await expect(saver.deleteThread(run.id)).rejects.toMatchObject({code:'AGENT_HISTORY_PRESERVED'});
  await db.query("UPDATE agent_checkpoints SET checkpointJson=N'{\"type\":\"json\",\"data\":\"e30=\"}' WHERE runId=@0",[run.id]);
  await expect(saver.getTuple(saved)).rejects.toMatchObject({code:'AGENT_STATE_INTEGRITY'});
  await store.cancel(actor,run.id);
  await expect(saver.putWrites(saved,[['result','late']],'task')).rejects.toMatchObject({code:'AGENT_LEASE_LOST'});
});
it('atomically batches mixed writes, preserving ordinary values and replacing reserved channels',async()=>{
  const {lease,config}=await setup(),saver=new SqlAgentCheckpointer(store,lease);
  const saved=await saver.put(config,emptyCheckpoint(),{source:'input',step:-1,parents:{}},{});
  await saver.putWrites(saved,[['result','first'],['other',{value:2}],['__error__','old error']],'mixed');
  await saver.putWrites(saved,[['result','ignored'],['other',{value:99}],['__error__','new error']],'mixed');
  const tuple=await saver.getTuple(saved);
  expect(tuple?.pendingWrites).toEqual(expect.arrayContaining([
    ['mixed','result','first'],['mixed','other',{value:2}],['mixed','__error__','new error'],
  ]));
  expect(tuple?.pendingWrites).toHaveLength(3);
  const writes=Array.from({length:128},(_,index)=>['result',index] as [string,unknown]);
  await saver.putWrites(saved,writes,'wide');
  const restored=await new SqlAgentCheckpointer(store,lease).getTuple(saved);
  expect(restored?.pendingWrites?.filter(write=>write[0]==='wide').map(write=>write[2])).toEqual(writes.map(write=>write[1]));
});
