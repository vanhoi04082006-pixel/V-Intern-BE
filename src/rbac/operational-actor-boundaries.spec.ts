import {ConfigService} from '@nestjs/config';
import type {DataSource} from 'typeorm';
import type {PermissionsService} from './permissions.service';
import {cvProcessingCommand} from '../applications/cv-processing-commands';
import {prioritizeCvProcessing} from '../applications/cv-processing-priority';
import {DomainWorkerOperations} from '../operations/domain-worker-operations.service';
import {PlanningJobOperations} from '../ai-generation/planning-job-operations.service';
import type {AiGenerationService} from '../ai-generation/ai-generation.service';
import {RepositoryCreationOperations} from '../github/repository-creation-operations.service';
import {GithubApiError} from '../github/github-client';
import {changeLocalAiControl} from '../ai/operations/local-ai-operations';
import {saveLocalPolicy} from '../ai/operations/local-ai-policy';
const actor='00000000-0000-4000-8000-000000000001',id='00000000-0000-4000-8000-000000000002',requestId='00000000-0000-4000-8000-000000000003';
const version='0x0000000000000001';
function fixture(){
 const query=jest.fn(async(sql:string)=>sql.includes('FROM session_repositories')?[{sessionId:id,ownerUserId:'owner',githubOwnerId:'123',ownerLogin:'fixture',repoName:'fixture',repoId:null,status:'failed',creationState:'uncertain',version,busy:0}]:[]);
 const em={query},db={query,transaction:async(work:(manager:typeof em)=>Promise<unknown>)=>work(em)} as unknown as DataSource;
 const permissions={hasRole:async()=>true,accessSnapshot:async()=>({roles:new Set(['admin']),permissions:new Set(['settings.update'])})} as unknown as PermissionsService;
 return {db,query,permissions};
}
const cases:Array<[string,(f:ReturnType<typeof fixture>)=>Promise<unknown>]>=[
 ['CV retry/cancel',f=>cvProcessingCommand(f.db,actor,id,'cancel',{requestId,version})],
 ['CV priority',f=>prioritizeCvProcessing(f.db,actor,id,{requestId,version,revision:1,priority:2})],
 ['worker controls',f=>new DomainWorkerOperations(f.db,f.permissions).command(actor,{requestId,queue:'cv',action:'pause',version:0})],
 ['planning commands',f=>new PlanningJobOperations(f.db,f.permissions,{} as AiGenerationService).command(actor,id,{requestId,action:'cancel',version:1,reason:'Cancel after checking the isolated fixture.'})],
 ['repository creation authorization',f=>{
  const deps=[f.db,f.permissions,{token:async()=>({token:'synthetic-only',connection:{githubUserId:'123'}})},{call:async()=>{throw new GithubApiError(404);}}] as unknown as ConstructorParameters<typeof RepositoryCreationOperations>;
  return new RepositoryCreationOperations(...deps).authorize(actor,id,{requestId,version,action:'authorize_new_attempt',reason:'Reconciled the synthetic unknown outcome.',acknowledgeUnknownOutcome:true});
 }],
 ['local inference controls',f=>changeLocalAiControl(f.db,actor,{action:'pause',version:0})],
 ['local startup policy',f=>saveLocalPolicy(f.db,new ConfigService(),actor,{version:0,endpoint:'http://127.0.0.1:11434',model:'fixture:local',modelMap:{},timeoutMs:30000,contextTokens:8192,maxOutputTokens:1024,keepAliveSeconds:30,maxRetries:0})],
];
it.each(cases)('refuses %s when the initial role check succeeds but the transaction no longer observes an active Admin',async(_name,run)=>{
 const f=fixture();await expect(run(f)).rejects.toMatchObject({status:403});
 expect(f.query.mock.calls.some(([sql])=>/\b(?:UPDATE|INSERT|DELETE)\b/.test(sql))).toBe(false);
});
