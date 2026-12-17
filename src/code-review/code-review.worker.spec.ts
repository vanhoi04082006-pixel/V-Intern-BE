import { ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { DomainWorkers } from '../operations/domain-workers.service';
import { CodeReviewService } from './code-review.service';
import { CodeReviewWorker } from './code-review.worker';
import * as jobs from './code-review-job-state';
jest.mock('./code-review-job-state',()=>({...jest.requireActual('./code-review-job-state'),claimReviewJob:jest.fn(),heartbeatReviewJob:jest.fn(),waitForReviewAi:jest.fn(),failReviewAdmission:jest.fn()}));
const claim=jest.mocked(jobs.claimReviewJob),heartbeat=jest.mocked(jobs.heartbeatReviewJob),wait=jest.mocked(jobs.waitForReviewAi),fail=jest.mocked(jobs.failReviewAdmission);
function fixture(overrides:Record<string,string>={}){
 const em={query:jest.fn()},metadata={id:'review',submissionId:'submission',requestedById:'student',jobPhase:'queued',status:'queued',contextHash:null,
  deadlineAt:new Date(Date.now()+600000),expired:false,leaseExpired:false};
 const db={query:jest.fn().mockResolvedValue([metadata]),transaction:jest.fn(async(work:(manager:typeof em)=>Promise<unknown>)=>work(em))};
 const context={submission:{id:'submission'},task:{id:'task'},actorId:'mentor',contextHash:'a'.repeat(64)};
 const service={registerDurableDispatcher:jest.fn(),reviewProviderConfigured:true,prepareDurableReview:jest.fn().mockResolvedValue(context),executeReservedReview:jest.fn().mockResolvedValue(undefined)};
 const workers={register:jest.fn(),observe:jest.fn(),canPoll:jest.fn().mockResolvedValue(true),beforeClaim:jest.fn().mockResolvedValue(true)};
 claim.mockReset().mockResolvedValue({reviewId:'review',token:'private-token',requestedById:'student'});heartbeat.mockReset().mockResolvedValue(true);wait.mockReset().mockResolvedValue(undefined);fail.mockReset().mockResolvedValue(true);
 const worker=new CodeReviewWorker(db as unknown as DataSource,service as unknown as CodeReviewService,new ConfigService({NODE_ENV:'test',AI_PROVIDER:'mock',...overrides}),workers as unknown as DomainWorkers);
 return {worker,db,em,metadata,service,workers,context};
}
afterEach(()=>jest.useRealTimers());
it('does not bypass an explicitly disabled worker through the direct submission dispatcher',async()=>{
 const f=fixture({CODE_REVIEW_WORKER_ENABLED:'false'});
 await f.service.registerDurableDispatcher.mock.calls[0][0]('review');await f.worker.scan();
 expect(f.db.query).not.toHaveBeenCalled();expect(claim).not.toHaveBeenCalled();expect(f.service.executeReservedReview).not.toHaveBeenCalled();
});
it('leaves paused fresh work queued but runs expired-lease maintenance without a dispatch',async()=>{
 const f=fixture();f.workers.canPoll.mockResolvedValue(false);await f.worker.process('review');
 expect(f.service.prepareDurableReview).not.toHaveBeenCalled();expect(claim).not.toHaveBeenCalled();
 Object.assign(f.metadata,{status:'running',jobPhase:'grading',leaseExpired:true,contextHash:'a'.repeat(64)});await f.worker.process('review');
 expect(claim).toHaveBeenCalledWith(f.em,'review','a'.repeat(64),false);expect(f.service.executeReservedReview).not.toHaveBeenCalled();
});
it('persists waiting-for-AI without dispatching a business attempt or model call',async()=>{
 const f=fixture();f.service.reviewProviderConfigured=false;await f.worker.process('review');
 expect(wait).toHaveBeenCalledWith(f.em,expect.objectContaining({reviewId:'review'}));expect(f.service.executeReservedReview).not.toHaveBeenCalled();
});
it('bounds local active work, preserves a stable claim and rejects new work during shutdown',async()=>{
 const f=fixture();let release!:()=>void;f.service.executeReservedReview.mockImplementation(()=>new Promise<void>(resolve=>{release=resolve;}));
 const running=f.worker.process('review');for(let n=0;n<20&&!release;n++)await Promise.resolve();
 expect(release).toBeDefined();await f.worker.process('other');expect(claim).toHaveBeenCalledTimes(1);
 release();await running;await f.worker.onModuleDestroy();const reads=f.db.query.mock.calls.length;await f.worker.process('after-stop');expect(f.db.query).toHaveBeenCalledTimes(reads);
});
it('fails revoked admission authority before acquiring a lease or calling external work',async()=>{
 const f=fixture();f.service.prepareDurableReview.mockRejectedValue(new ForbiddenException('PRIVATE_AUTHORITY_CANARY'));
 await f.worker.process('review');expect(fail).toHaveBeenCalledWith(f.em,'review','AI_REVIEWER_UNAVAILABLE');expect(claim).not.toHaveBeenCalled();expect(f.service.executeReservedReview).not.toHaveBeenCalled();
});
it('aborts the current execution on heartbeat loss and never acquires a replacement attempt in that call',async()=>{
 jest.useFakeTimers();const f=fixture();heartbeat.mockResolvedValue(false);let signal:AbortSignal|undefined;
 f.service.executeReservedReview.mockImplementation((...args:unknown[])=>new Promise<void>(resolve=>{
  signal=(args[5] as {signal:AbortSignal}).signal;signal.addEventListener('abort',()=>resolve(),{once:true});
 }));
 const running=f.worker.process('review');for(let n=0;n<30&&!signal;n++)await Promise.resolve();expect(signal).toBeDefined();
 await jest.advanceTimersByTimeAsync(15000);await running;expect(signal?.aborted).toBe(true);expect(claim).toHaveBeenCalledTimes(1);
});
it('requires a fresh matching context inside the domain commit callback',async()=>{
 const f=fixture();f.service.executeReservedReview.mockImplementation(async(...args:unknown[])=>{
  f.service.prepareDurableReview.mockResolvedValueOnce({...f.context,contextHash:'b'.repeat(64)});
  await expect((args[5] as {revalidate:(manager:typeof f.em)=>Promise<void>}).revalidate(f.em)).rejects.toMatchObject({status:409});
 });
 await f.worker.process('review');expect(f.service.prepareDurableReview).toHaveBeenLastCalledWith('submission','student',f.em);
});
it('drains for the bounded shutdown window, aborts remaining work and continues refusing new dispatch',async()=>{
 jest.useFakeTimers();const f=fixture();let signal:AbortSignal|undefined;
 f.service.executeReservedReview.mockImplementation((...args:unknown[])=>new Promise<void>(resolve=>{
  signal=(args[5] as {signal:AbortSignal}).signal;signal.addEventListener('abort',()=>resolve(),{once:true});
 }));
 const running=f.worker.process('review');for(let n=0;n<30&&!signal;n++)await Promise.resolve();expect(signal).toBeDefined();
 const stopping=f.worker.onModuleDestroy();await jest.advanceTimersByTimeAsync(25000);await Promise.all([running,stopping]);
 expect(signal?.aborted).toBe(true);const reads=f.db.query.mock.calls.length;await f.worker.process('new');expect(f.db.query).toHaveBeenCalledTimes(reads);
});
