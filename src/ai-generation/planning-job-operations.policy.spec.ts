import { planningCommand,planningCommandHash,planningPage } from './planning-job-operations.policy';
const requestId='00000000-0000-4000-8000-000000000001';
it('requires explicit bounded domain intent and distinguishes a new inference from cancellation',()=>{
 expect(planningCommand({requestId,action:'cancel',version:null,reason:'Stop the obsolete draft request.'})).toMatchObject({action:'cancel',version:null});
 const retry={requestId,action:'retry',version:3,reason:'Review completed; retry the same context.',acknowledgeNewInference:true};expect(planningCommand(retry)).toMatchObject(retry);
 for(const value of [{...retry,acknowledgeNewInference:false},{...retry,version:-1},{...retry,version:1.5},{...retry,reason:'short'},{...retry,provider:'cloud'},{...retry,action:'publish'}])expect(()=>planningCommand(value)).toThrow('PLANNING_COMMAND_INVALID');
});
it('binds exact replay to actor, plan, version and reviewed reason without exposing input in errors',()=>{
 const intent=planningCommand({requestId,action:'cancel',version:2,reason:'Stop the obsolete draft request.'});
 expect(planningCommandHash('actor','plan',intent)).not.toBe(planningCommandHash('other','plan',intent));
 expect(planningCommandHash('actor','plan',intent)).not.toBe(planningCommandHash('actor','other',intent));
 expect(planningCommandHash('actor','plan',intent)).not.toBe(planningCommandHash('actor','plan',{...intent,version:3}));
});
it('pages only known SQL metadata streams with bounded parameters',()=>{
 expect(planningPage({stream:'attempts',page:'3',pageSize:'25'})).toEqual({stream:'attempts',page:3,pageSize:25});
 expect(()=>planningPage({stream:'attempts; DROP TABLE users'})).toThrow();expect(()=>planningPage({page:'1 OR 1=1'})).toThrow();expect(()=>planningPage({pageSize:'5000'})).toThrow();
});
