import { EntityManager } from 'typeorm';
import type { RepositoryAccessJob } from './repository-access.queue';

/** Domain transaction only. Public receipt ID is separate from the private lease token. */
export async function recordRepositoryAccessClaim(em:Pick<EntityManager,'query'>,job:RepositoryAccessJob,priorLeaseToken:string|null){
 await em.query(`IF @2 IS NOT NULL BEGIN
   UPDATE repository_access_attempts SET status='interrupted',completedAt=SYSUTCDATETIME(),errorCode='LEASE_EXPIRED'
    WHERE jobId=@0 AND leaseToken=@2 AND status='leased';
   IF NOT EXISTS(SELECT 1 FROM repository_access_attempts WHERE leaseToken=@2) AND @3>1
    INSERT INTO repository_access_attempts(jobId,leaseToken,attempt,status,startedAt,completedAt,legacyObservation,errorCode)
    VALUES(@0,@2,@3-1,'interrupted',NULL,SYSUTCDATETIME(),1,'LEASE_EXPIRED');
  END;
  INSERT INTO repository_access_attempts(jobId,leaseToken,attempt,status,startedAt)
   VALUES(@0,@1,@3,'leased',SYSUTCDATETIME());`,[job.id,job.leaseToken,priorLeaseToken,job.attempts]);
}
export async function finishRepositoryAccessAttempt(em:Pick<EntityManager,'query'>,job:RepositoryAccessJob,status:string,code:string|null,effect:Record<string,unknown>){
 const kind=typeof effect.kind==='string'&&/^[a-zA-Z0-9._-]{1,64}$/.test(effect.kind)?effect.kind:null;
 await em.query(`UPDATE h SET status=@2,errorCode=@3,outcomeKind=@4,completedAt=SYSUTCDATETIME(),
   nextAttemptAt=CASE WHEN @2 IN('retry','waiting_user') THEN j.nextAttemptAt ELSE NULL END
  FROM repository_access_attempts h JOIN repository_access_jobs j ON j.id=h.jobId
  WHERE h.jobId=@0 AND h.leaseToken=@1 AND h.status='leased';
  IF NOT EXISTS(SELECT 1 FROM repository_access_attempts WHERE leaseToken=@1)
   INSERT INTO repository_access_attempts(jobId,leaseToken,attempt,status,startedAt,completedAt,legacyObservation,errorCode,outcomeKind,nextAttemptAt)
   SELECT id,@1,@5,@2,NULL,SYSUTCDATETIME(),1,@3,@4,CASE WHEN @2 IN('retry','waiting_user') THEN nextAttemptAt ELSE NULL END
   FROM repository_access_jobs WHERE id=@0;`,[job.id,job.leaseToken,status,code,kind,job.attempts]);
}
