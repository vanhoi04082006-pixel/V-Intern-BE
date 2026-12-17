import {parseWorkerCommand,workerCommandHash,workerIdentity,workerAvailability} from './domain-worker.policy';
const actor='00000000-0000-4000-8000-000000000001',requestId='00000000-0000-4000-8000-000000000002',workerId='00000000-0000-4000-8000-000000000003';
it('accepts bounded operational changes only and rejects business payloads/unknown queues',()=>{
 expect(parseWorkerCommand({action:'pause',queue:'cv',requestId,version:0})).toMatchObject({action:'pause',queue:'cv',version:0});
 expect(parseWorkerCommand({action:'concurrency',queue:'cv',requestId,version:1,limit:null})).toHaveProperty('limit',null);
 expect(parseWorkerCommand({action:'suspend_worker',queue:'mail',workerId,requestId,version:1})).toHaveProperty('workerId',workerId);
 for(const extra of [{action:'replay'},{queue:'unknown'},{version:-1},{action:'concurrency',limit:0},{action:'concurrency',limit:65},{action:'suspend_worker',workerId:'not-a-uuid'},{payload:{email:'must-not-replay'}}])expect(()=>parseWorkerCommand({action:'pause',queue:'cv',requestId,version:0,...extra})).toThrow();
});
it('binds replay identity to actor and exact operational intent, with canonical UUID casing',()=>{
 const command=parseWorkerCommand({action:'resume',queue:'cv',requestId,version:1});
 expect(workerCommandHash(actor,command)).toBe(workerCommandHash(actor.toUpperCase(),{...command,requestId:requestId.toUpperCase()}));
 expect(workerCommandHash(actor,command)).not.toBe(workerCommandHash(workerId,command));
 expect(workerCommandHash(actor,command)).not.toBe(workerCommandHash(actor,{...command,version:2}));
 expect(workerIdentity(actor,'cv')).toBe(workerIdentity(actor,'cv'));
 expect(workerIdentity(actor,'cv')).not.toBe(workerIdentity(workerId,'cv'));
 expect(workerIdentity(actor,'cv')).not.toBe(workerIdentity(actor,'mail'));
});
it('states observed heartbeat availability without treating missing/old evidence as a healthy idle worker',()=>{
 const now=new Date('2026-12-04T00:01:00Z'),heartbeat=new Date('2026-12-04T00:00:50Z');
 expect(workerAvailability({enabled:true,heartbeatAt:null,suspended:false,stopping:false,activeClaims:null},now)).toBe('unknown');
 expect(workerAvailability({enabled:true,heartbeatAt:new Date('2026-12-04T00:00:00Z'),suspended:false,stopping:false,activeClaims:0},now)).toBe('offline');
 expect(workerAvailability({enabled:true,heartbeatAt:heartbeat,suspended:true,stopping:false,activeClaims:0},now)).toBe('suspended');
 expect(workerAvailability({enabled:true,heartbeatAt:heartbeat,suspended:false,stopping:false,activeClaims:2},now)).toBe('busy');
 expect(workerAvailability({enabled:true,heartbeatAt:heartbeat,suspended:false,stopping:false,activeClaims:0},now)).toBe('idle');
 expect(workerAvailability({enabled:false,heartbeatAt:heartbeat,suspended:false,stopping:false,activeClaims:0},now)).toBe('disabled');
 expect(workerAvailability({enabled:true,heartbeatAt:heartbeat,suspended:false,stopping:true,activeClaims:1},now)).toBe('stopping');
});
