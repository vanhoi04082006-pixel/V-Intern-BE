export interface ReviewRecoveryObservation {
 status:string;phase:string|null;deadlineExpired:boolean;leaseActive:boolean;contextMatches:boolean;attempts:number|null;
}
/** Recovery of a durable business job is distinct from inference admission recovery. */
export function reviewJobRecovery(row:ReviewRecoveryObservation){
 if(!['queued','waiting_ai','running'].includes(row.status))return 'leave';
 if(row.phase===null||row.attempts===null)return 'legacy_review';
 if(row.deadlineExpired)return 'fail_expired';
 if(!row.contextMatches)return 'fail_context';
 if(row.leaseActive)return 'leave';
 if(['grading','running'].includes(row.phase))return 'fail_interrupted';
 if(row.attempts>=3)return 'fail_exhausted';
 if(['claimed','collecting'].includes(row.phase))return 'requeue_undispatched';
 if(['queued','waiting_ai'].includes(row.phase))return 'claim';
 return 'leave';
}
export function reviewWaitSeconds(checks:number){
 if(!Number.isSafeInteger(checks)||checks<0||checks>10000)throw Error('Invalid review availability check count');
 return Math.min(300,5*2**Math.min(checks,6));
}
