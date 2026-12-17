import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { DomainWorkers } from './domain-workers.service';
it('continues shutdown after an in-flight SQL heartbeat fails, without permitting new claims',async()=>{
 let fail!:(error:Error)=>void;const pending=new Promise<void>((_,reject)=>{fail=reject;}),transaction=jest.fn().mockReturnValue(pending);
 const workers=new DomainWorkers({transaction} as unknown as DataSource,new ConfigService({NODE_ENV:'test'}));workers.register('cv',true,1);
 const heartbeat=workers.heartbeat();void heartbeat.catch(()=>undefined);const shutdown=workers.onModuleDestroy();fail(Error('Synthetic SQL offline during shutdown'));
 await expect(shutdown).resolves.toBeUndefined();expect(await workers.canPoll('cv')).toBe(false);expect(transaction).toHaveBeenCalledTimes(1);
});
