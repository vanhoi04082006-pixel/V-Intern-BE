import { reviewJobRecovery, reviewWaitSeconds } from './code-review-job.policy';

const pending={status:'queued',phase:'queued',deadlineExpired:false,leaseActive:false,contextMatches:true,attempts:0};
it('admits queued and available waiting work without inventing prior attempts',()=>{
 expect(reviewJobRecovery(pending)).toBe('claim');expect(reviewJobRecovery({...pending,status:'waiting_ai',phase:'waiting_ai'})).toBe('claim');
 expect(reviewJobRecovery({...pending,status:'running',phase:'claimed',leaseActive:true})).toBe('leave');
});
it.each(['claimed','collecting'])('recovers an undispatched %s lease using read-only acquisition only',phase=>{
 expect(reviewJobRecovery({...pending,status:'running',phase})).toBe('requeue_undispatched');
});
it.each(['grading','running'])('never automatically replays an expired dispatched %s attempt',phase=>{
 expect(reviewJobRecovery({...pending,status:'running',phase,attempts:1})).toBe('fail_interrupted');
});
it('keeps historical running work and completed/cancelled outcomes outside automatic recovery',()=>{
 expect(reviewJobRecovery({...pending,status:'running',phase:null,attempts:null})).toBe('legacy_review');
 for(const status of ['awaiting_instructor','needs_changes','failed','inconclusive','cancelled'])expect(reviewJobRecovery({...pending,status})).toBe('leave');
});
it('fails changed context, expired deadline and spent budgets even when a queue cannot admit new work',()=>{
 expect(reviewJobRecovery({...pending,contextMatches:false})).toBe('fail_context');
 expect(reviewJobRecovery({...pending,deadlineExpired:true,leaseActive:true})).toBe('fail_expired');
 expect(reviewJobRecovery({...pending,attempts:3})).toBe('fail_exhausted');
});
it('uses bounded exponential availability backoff without counting an inference attempt',()=>{
 expect([0,1,2,5,6,10000].map(reviewWaitSeconds)).toEqual([5,10,20,160,300,300]);
 for(const value of [-1,1.2,NaN,10001])expect(()=>reviewWaitSeconds(value)).toThrow();
});
