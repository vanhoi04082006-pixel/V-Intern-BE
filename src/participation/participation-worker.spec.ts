import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { ParticipationWorker } from './participation.worker';
import { ParticipationLedger } from './participation-ledger.service';
import { DomainWorkers } from '../operations/domain-workers.service';

it('registers the scan and refuses domain work while paused without inventing a successful refresh',async()=>{
 const controls={register:jest.fn(),observe:jest.fn(),canPoll:jest.fn().mockResolvedValue(false),beforeClaim:jest.fn()},query=jest.fn(),syncTask=jest.fn();
 const worker=new ParticipationWorker({query} as unknown as DataSource,{syncTask} as unknown as ParticipationLedger,new ConfigService({PARTICIPATION_WORKER_ENABLED:'false'}),controls as unknown as DomainWorkers);
 expect(controls.register).toHaveBeenCalledWith('participation',false,1);expect(await worker.tick()).toMatchObject({processed:0,paused:true});expect(query).not.toHaveBeenCalled();expect(syncTask).not.toHaveBeenCalled();expect(controls.observe).toHaveBeenLastCalledWith('participation',0,false);
 await worker.onModuleDestroy();expect(await worker.tick()).toMatchObject({processed:0});
});
it('drains the admitted ledger operation and stops the next scan unit after shutdown begins',async()=>{
 const controls={register:jest.fn(),observe:jest.fn(),canPoll:jest.fn().mockResolvedValue(true),beforeClaim:jest.fn().mockResolvedValue(true)};
 const query=jest.fn().mockResolvedValue([{id:'task-one'},{id:'task-two'}]);let release!:()=>void,entered!:()=>void;const hold=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{entered=resolve;});
 const syncTask=jest.fn().mockImplementationOnce(async()=>{entered();await hold;});
 const worker=new ParticipationWorker({query,transaction:(work:(em:object)=>unknown)=>work({})} as unknown as DataSource,{syncTask} as unknown as ParticipationLedger,new ConfigService({PARTICIPATION_WORKER_ENABLED:'true'}),controls as unknown as DomainWorkers);
 const running=worker.tick();let stop:Promise<void>|undefined,stopped=false;
 try{await started;stop=worker.onModuleDestroy().then(()=>{stopped=true;});await new Promise<void>(resolve=>setImmediate(resolve));expect(stopped).toBe(false);release();await running;await stop;expect(syncTask).toHaveBeenCalledTimes(1);expect(syncTask).toHaveBeenCalledWith('task-one');}
 finally{release();await running;await stop;}
});
