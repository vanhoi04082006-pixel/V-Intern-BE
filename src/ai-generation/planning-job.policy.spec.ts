import { planningIntent, planningRecovery, planningWaitSeconds } from './planning-job.policy';

const input={projectId:'00000000-0000-4000-8000-000000000001',sessionId:'00000000-0000-4000-8000-000000000002',sprintCount:2,startDate:'2026-12-01'};
describe('Planning domain job intent and conservative recovery',()=>{
 it('binds semantic request parameters independently of request identity and property ordering',()=>{
  const a=planningIntent(input),b=planningIntent({sessionId:input.sessionId.toUpperCase(),startDate:'2026-12-01T00:00:00Z',projectId:input.projectId,sprintCount:2,regenerate:false});
  expect(a).toEqual(b);expect(a.hash).toMatch(/^[a-f0-9]{64}$/);expect(a.json).not.toContain('requestId');
  expect(planningIntent({...input,sprintCount:3}).hash).not.toBe(a.hash);
 });
 it.each([{...input,sprintCount:0},{...input,suggestedSprintCount:9},{...input,startDate:'private-invalid-date'},{...input,regenerate:'yes'},{...input,projectId:'not-a-uuid'}])('rejects invalid server input without echoing it: %o',raw=>{
  expect(()=>planningIntent(raw)).toThrow('GENERATION_INTENT_INVALID');
 });
 it('backs off availability checks independently of inference attempt counts',()=>{
  expect([0,1,2,3,10,100].map(planningWaitSeconds)).toEqual([5,10,20,40,300,300]);
  expect(()=>planningWaitSeconds(-1)).toThrow();
 });
 it('recovers only undispatched queued/waiting work and never replays an ambiguous dispatch',()=>{
  const base={phase:'queued',status:'generating',deadlineExpired:false,leaseActive:false,contextMatches:true,attempts:0};
  expect(planningRecovery(base)).toBe('claim');
  expect(planningRecovery({...base,phase:'waiting_ai'})).toBe('claim');
  expect(planningRecovery({...base,phase:'claimed'})).toBe('requeue_undispatched');
  expect(planningRecovery({...base,phase:'running',attempts:1})).toBe('fail_interrupted');
  expect(planningRecovery({...base,leaseActive:true,phase:'running'})).toBe('leave');
  expect(planningRecovery({...base,contextMatches:false})).toBe('fail_context');
  expect(planningRecovery({...base,deadlineExpired:true})).toBe('fail_expired');
  expect(planningRecovery({...base,attempts:3})).toBe('fail_exhausted');
  expect(planningRecovery({...base,status:'confirmed'})).toBe('leave');
  expect(planningRecovery({...base,status:'cancelled'})).toBe('leave');
  expect(planningRecovery({...base,phase:null})).toBe('legacy_review');
 });
});
