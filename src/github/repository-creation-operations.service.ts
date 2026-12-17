import {lockActiveAdmin} from '../rbac/active-admin';
import { BadRequestException,ConflictException,ForbiddenException,Injectable,NotFoundException,ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DataSource,EntityManager } from 'typeorm';
import { PermissionsService } from '../rbac/permissions.service';
import { GithubAuthService } from './github-auth.service';
import { GithubApiError,GithubClient } from './github-client';
import { repositoryCreationResolution } from './repository-creation.policy';
import { repositoryAccessFilters } from './repository-access-report.policy';

const columns=`sessionId,ownerUserId,githubOwnerId,ownerLogin,repoName,repoId,status,errorCode,creationState,creationAttemptId,
 creationRetryCount,nextCreationAttemptAt,updatedAt,CONVERT(varchar(18),CONVERT(binary(8),creationVersion),1) version,
 CASE WHEN status='provisioning' AND updatedAt>DATEADD(minute,-3,SYSUTCDATETIME()) THEN 1 ELSE 0 END busy`;
function resolvable(row:{status:string;creationState:string;busy:number}){return !row.busy&&row.status!=='ready'&&['legacy_unknown','uncertain','dispatching','definite_failed','exhausted'].includes(row.creationState);}
@Injectable()
export class RepositoryCreationOperations{
 constructor(private readonly db:DataSource,private readonly permissions:PermissionsService,private readonly auth:GithubAuthService,private readonly client:GithubClient){}
 private async admin(actor:string,em?:EntityManager){if(!await this.permissions.hasRole(actor,'admin',em))throw new ForbiddenException('Repository creation resolution requires an administrator.');}
 private async row(db:Pick<EntityManager,'query'>|DataSource,id:string,lock=false){
  if(!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id))throw new BadRequestException('Invalid session ID.');
  const [row]=await db.query(`SELECT ${columns} FROM session_repositories ${lock?'WITH(UPDLOCK,HOLDLOCK)':''} WHERE sessionId=@0`,[id]);
  if(!row)throw new NotFoundException('Session repository not found.');return row;
 }
 async detail(actor:string,id:string,raw:unknown){
  await this.admin(actor);
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(key=>!['page','pageSize'].includes(key)))throw new BadRequestException('Invalid creation history page.');
  const q=repositoryAccessFilters(raw),row=await this.row(this.db,id);
  const [counts]=await this.db.query('SELECT COUNT_BIG(*) total FROM repository_creation_attempts WHERE sessionId=@0',[id]);
  const items=await this.db.query(`SELECT id,actorId,status,dispatchedAt,completedAt,errorCode,CONVERT(varchar(20),remoteRepoId) remoteRepoId FROM repository_creation_attempts
   WHERE sessionId=@0 ORDER BY dispatchedAt DESC,id DESC OFFSET @1 ROWS FETCH NEXT @2 ROWS ONLY`,[id,(q.page-1)*q.pageSize,q.pageSize]);
  return {repository:{...row,githubOwnerId:String(row.githubOwnerId),repoId:row.repoId===null?null:String(row.repoId),busy:Boolean(row.busy),canAuthorize:resolvable(row)},
   attempts:{items,total:Number(counts.total),page:q.page,pageSize:q.pageSize},historyScope:'Creation receipts observed since instrumentation; legacy attempts and their timing may be unknown.',
   resolutionScope:'Authorization does not send POST. It allows the domain provision workflow to make a new bounded attempt after fresh checks.'};
 }
 async authorize(actor:string,id:string,raw:unknown){
  await this.admin(actor);const intent=repositoryCreationResolution(raw),hash=createHash('sha256').update(JSON.stringify([actor.toLowerCase(),id.toLowerCase(),intent])).digest('hex');
  const replay=(prior:{requestHash:string;resultJson:string})=>{if(prior.requestHash!==hash)throw new ConflictException('Command UUID already used for another actor or intent.');return JSON.parse(prior.resultJson) as Record<string,unknown>;};
  const [prior]=await this.db.query('SELECT requestHash,resultJson FROM repository_creation_commands WHERE requestId=@0',[intent.requestId]);if(prior)return replay(prior);
  const before=await this.row(this.db,id);
  if(before.version.toLowerCase()!==intent.version||!resolvable(before))throw new ConflictException('Repository state changed, is active, or does not allow a new creation authorization.');
  const credentials=await this.auth.token(before.ownerUserId);
  if(String(credentials.connection.githubUserId)!==String(before.githubOwnerId))throw new ConflictException('Repository owner identity changed; reconcile the account first.');
  // A fresh readback is mandatory. GET404 alone never authorizes an automatic replay.
  let absent=false;
  try{await this.client.call(`/repos/${encodeURIComponent(before.ownerLogin)}/${encodeURIComponent(before.repoName)}`,credentials.token);}
  catch(error){if(error instanceof GithubApiError&&error.upstreamStatus===404)absent=true;else throw new ServiceUnavailableException({code:'GITHUB_CREATION_READBACK_FAILED',message:'Không đối soát được repository. Chưa cấp phép lượt tạo mới.'});}
  if(!absent)throw new ConflictException('Repository is visible. Use the existing readback reconciliation; no new create attempt is allowed.');
  return this.db.transaction(async em=>{
   await lockActiveAdmin(em,actor,'settings.update');
   const [existing]=await em.query('SELECT requestHash,resultJson FROM repository_creation_commands WITH(UPDLOCK,HOLDLOCK) WHERE requestId=@0',[intent.requestId]);if(existing)return replay(existing);
   await this.admin(actor,em);const current=await this.row(em,id,true);
   if(current.version.toLowerCase()!==intent.version||!resolvable(current))throw new ConflictException('Repository state changed during readback; refresh before authorizing.');
   const [updated]=await em.query(`UPDATE session_repositories SET creationState='unattempted',creationRetryCount=0,nextCreationAttemptAt=NULL,creationAttemptId=NULL,leaseId=NEWID(),
    status='failed',errorCode='GITHUB_CREATION_AUTHORIZED',updatedAt=SYSUTCDATETIME()
    OUTPUT CONVERT(varchar(18),CONVERT(binary(8),inserted.creationVersion),1) version WHERE sessionId=@0`,[id]);
   const result={sessionId:id,creationState:'unattempted',version:updated.version,authorizedNextAttempt:true,automaticDispatchPerformed:false};
   await em.query("INSERT INTO audit_logs(actorId,action,targetType,targetId,detail) VALUES(@0,'github.repository_creation.authorized','session_repository',@1,@2)",[actor,id,JSON.stringify({requestId:intent.requestId,expectedVersion:intent.version,previousState:current.creationState,acknowledgeUnknownOutcome:true,reason:intent.reason,readback:'404_observed_not_proof_of_noncreation'})]);
   await em.query('INSERT INTO repository_creation_commands(requestId,actorId,sessionId,requestHash,resultJson) VALUES(@0,@1,@2,@3,@4)',[intent.requestId,actor,id,hash,JSON.stringify(result)]);
   return result;
  });
 }
}
