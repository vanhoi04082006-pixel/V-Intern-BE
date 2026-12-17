import { ConflictException,HttpException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource,EntityManager } from 'typeorm';
import { GithubApiError } from './github-client';

export function repositoryCreationErrorCode(error:unknown){
 const response=error instanceof HttpException?error.getResponse():null;
 const code=response&&typeof response==='object'&&'code' in response?response.code:null;
 return typeof code==='string'&&/^GITHUB_[A-Z_]{1,56}$/.test(code)?code:'GITHUB_PROVISION_FAILED';
}
/** Called only when the existing provisioning lease has become recoverable. */
export async function recoverRepositoryCreation(em:Pick<EntityManager,'query'>,sessionId:string){
 await em.query(`UPDATE a SET status='uncertain',completedAt=SYSUTCDATETIME(),errorCode='GITHUB_CREATION_INTERRUPTED'
  FROM repository_creation_attempts a JOIN session_repositories r ON r.creationAttemptId=a.id
  WHERE r.sessionId=@0 AND r.creationState='dispatching' AND a.status='dispatching';
  UPDATE session_repositories SET creationState='uncertain' WHERE sessionId=@0 AND creationState='dispatching';`,[sessionId]);
}
/** Commit the intent before POST. Unknown SQL commit outcome means do not dispatch. */
export async function beginRepositoryCreation(db:DataSource,sessionId:string,leaseId:string,actorId:string){
 const id=randomUUID();
 await db.transaction(async em=>{
  const [row]=await em.query('SELECT creationState,creationRetryCount,nextCreationAttemptAt,leaseId,status,SYSUTCDATETIME() utcNow FROM session_repositories WITH(UPDLOCK,HOLDLOCK) WHERE sessionId=@0',[sessionId]);
  if(!row||String(row.leaseId).toLowerCase()!==leaseId.toLowerCase()||row.status!=='provisioning')throw new ConflictException({code:'GITHUB_PROVISION_CONTEXT_CHANGED',message:'Repository provisioning ownership changed.'});
  if(row.creationState==='exhausted'||row.creationRetryCount>=3)throw new ConflictException({code:'GITHUB_CREATION_RETRY_EXHAUSTED',message:'Automatic creation attempts exhausted; Admin review is required.'});
  if(!['unattempted','definite_failed'].includes(row.creationState))throw new ConflictException({code:'GITHUB_CREATION_REVIEW_REQUIRED',message:'Creation outcome is unknown. Only readback is automatic; Admin must explicitly authorize another attempt.'});
  if(row.nextCreationAttemptAt&&row.nextCreationAttemptAt>row.utcNow)throw new ConflictException({code:'GITHUB_CREATION_BACKOFF',message:'Repository creation is waiting for its retry backoff.'});
  await em.query("UPDATE session_repositories SET creationState='dispatching',creationAttemptId=@2,creationRetryCount=creationRetryCount+1,nextCreationAttemptAt=NULL,updatedAt=SYSUTCDATETIME() WHERE sessionId=@0 AND leaseId=@1",[sessionId,leaseId,id]);
  await em.query("INSERT INTO repository_creation_attempts(id,sessionId,actorId,status) VALUES(@0,@1,@2,'dispatching')",[id,sessionId,actorId]);
  await em.query("INSERT INTO audit_logs(actorId,action,targetType,targetId,detail) VALUES(@0,'github.repository_creation.dispatched','session_repository',@1,@2)",[actorId,sessionId,JSON.stringify({attemptId:id})]);
 });
 return id;
}
export async function failRepositoryCreation(db:DataSource,sessionId:string,leaseId:string,attemptId:string,error:unknown){
 const definite=error instanceof GithubApiError&&error.upstreamStatus>=400&&error.upstreamStatus<500&&error.upstreamStatus!==408;
 const code=definite?'GITHUB_CREATION_REJECTED':'GITHUB_CREATION_OUTCOME_UNKNOWN';
 await db.transaction(async em=>{
  const [row]=await em.query("SELECT creationRetryCount FROM session_repositories WITH(UPDLOCK,HOLDLOCK) WHERE sessionId=@0 AND leaseId=@1 AND creationAttemptId=@2 AND creationState='dispatching'",[sessionId,leaseId,attemptId]);
  if(!row)return;
  const state=definite?(row.creationRetryCount>=3?'exhausted':'definite_failed'):'uncertain',delay=30*2**Math.max(0,row.creationRetryCount-1);
  await em.query("UPDATE session_repositories SET creationState=@3,nextCreationAttemptAt=CASE WHEN @3='definite_failed' THEN DATEADD(second,@4,SYSUTCDATETIME()) ELSE NULL END,status='failed',errorCode=@5,updatedAt=SYSUTCDATETIME() WHERE sessionId=@0 AND leaseId=@1 AND creationAttemptId=@2",[sessionId,leaseId,attemptId,state,delay,code]);
  await em.query("UPDATE repository_creation_attempts SET status=@1,errorCode=@2,completedAt=SYSUTCDATETIME() WHERE id=@0 AND status='dispatching'",[attemptId,definite?'rejected':'uncertain',code]);
  await em.query("INSERT INTO audit_logs(actorId,action,targetType,targetId,detail) VALUES(NULL,'github.repository_creation.outcome','session_repository',@0,@1)",[sessionId,JSON.stringify({attemptId,state,code})]);
 });
 return code;
}
export async function confirmRepositoryCreation(db:DataSource,sessionId:string,leaseId:string,remote:{id:number;owner:{login:string};name:string;default_branch:string}){
 return db.transaction(async em=>{
  const [row]=await em.query(`UPDATE session_repositories WITH(UPDLOCK,HOLDLOCK) SET status='ready',repoId=@2,ownerLogin=@3,htmlUrl=@4,defaultBranch=@5,
    creationState='confirmed',nextCreationAttemptAt=NULL,errorCode=NULL,updatedAt=SYSUTCDATETIME()
    OUTPUT inserted.creationAttemptId WHERE sessionId=@0 AND leaseId=@1`,[sessionId,leaseId,remote.id,remote.owner.login,`https://github.com/${remote.owner.login}/${remote.name}`,remote.default_branch]);
  if(!row)throw new ConflictException({code:'GITHUB_PROVISION_CONTEXT_CHANGED',message:'Repository provisioning ownership changed.'});
  if(row.creationAttemptId)await em.query("UPDATE repository_creation_attempts SET status='confirmed',remoteRepoId=@1,errorCode=NULL,completedAt=SYSUTCDATETIME() WHERE id=@0",[row.creationAttemptId,remote.id]);
  await em.query("INSERT INTO audit_logs(actorId,action,targetType,targetId,detail) VALUES(NULL,'github.repository_creation.confirmed','session_repository',@0,@1)",[sessionId,JSON.stringify({attemptId:row.creationAttemptId??null,remoteRepoId:String(remote.id)})]);
 });
}
