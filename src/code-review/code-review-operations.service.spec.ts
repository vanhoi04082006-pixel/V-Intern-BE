import {CodeReviewOperations} from './code-review-operations.service';
import {cancelReviewJob} from './code-review-job-state';
import type {DataSource} from 'typeorm';
import type {PermissionsService} from '../rbac/permissions.service';
import type {CodeReviewService} from './code-review.service';
jest.mock('./code-review-job-state',()=>({cancelReviewJob:jest.fn(async()=>true),snapshotReviewAttempts:jest.fn()}));
const command={requestId:'12345678-1234-1234-1234-123456789abc',action:'cancel',version:1,reason:'Cancel the isolated queued review.'};
it('keeps command authorization on its transaction connection when the pool has no spare connection',async()=>{
 let inside=false;const query=jest.fn(async(sql:string)=>{
  if(sql.includes('sp_getapplock'))return [{result:0}];
  if(sql.includes('FROM users'))return [{id:'actor',status:'active'}];
  if(sql.includes('SELECT s.taskId'))return [{taskId:'task'}];
  if(sql.includes('r.controlVersion version'))return [{id:'review',submissionId:'submission',requestedById:'requester',version:1,status:'queued'}];
  return [];
 });
 const em={query},db={query,transaction:async(work:(manager:typeof em)=>Promise<unknown>)=>{inside=true;try{return await work(em);}finally{inside=false;}}};
 const accessSnapshot=jest.fn(async(_actor:string,reader?:unknown)=>{if(inside&&reader!==em)throw Error('SECOND_POOL_CONNECTION_FORBIDDEN');return {roles:new Set(['admin']),permissions:new Set(['settings.update'])};});
 const operations=new CodeReviewOperations(db as unknown as DataSource,{accessSnapshot} as unknown as PermissionsService,{} as CodeReviewService);
 await expect(operations.command('actor','review',command)).resolves.toMatchObject({status:'cancelled',officialGradeChanged:false});
 expect(accessSnapshot).toHaveBeenLastCalledWith('actor',em);
});
it('rechecks the command actor after a mid-request account lock before cancelling another requester job',async()=>{
 let status='active';const query=jest.fn(async(sql:string)=>{
  if(sql.includes('sp_getapplock')){status='locked';return [{result:0}];}
  if(sql.includes('FROM users'))return [{status}];
  if(sql.includes('SELECT s.taskId'))return [{taskId:'task'}];
  if(sql.includes('r.controlVersion version'))return [{id:'review',submissionId:'submission',requestedById:'other-active-requester',version:1,status:'queued'}];
  return [];
 });
 const em={query},db={query,transaction:async(work:(manager:typeof em)=>Promise<unknown>)=>work(em)};
 const accessSnapshot=async()=>({roles:new Set(['admin']),permissions:new Set(['settings.update'])});
 const operations=new CodeReviewOperations(db as unknown as DataSource,{accessSnapshot} as unknown as PermissionsService,{} as CodeReviewService);
 (cancelReviewJob as jest.Mock).mockClear();
 await expect(operations.command('actor','review',command)).rejects.toMatchObject({status:403});
 expect(cancelReviewJob).not.toHaveBeenCalled();expect(query.mock.calls.some(([sql])=>sql.includes('INSERT INTO code_review_commands'))).toBe(false);
});
