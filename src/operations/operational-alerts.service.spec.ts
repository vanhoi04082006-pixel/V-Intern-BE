import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { PermissionsService } from '../rbac/permissions.service';
import { OperationalAlertsService } from './operational-alerts.service';
describe('operational alert collector shutdown',()=>{
 it('cancels an in-flight sampler, releases only its own lease and joins shutdown without recording a false failure',async()=>{
  const query=jest.fn().mockResolvedValue([]),db={query} as unknown as DataSource,config=new ConfigService({NODE_ENV:'test',OPERATIONS_ALERTS_MONITOR_ENABLED:'true',OPERATIONS_ALERTS_SOURCE_ID:'shutdown-fixture'});
  let started!:()=>void;const began=new Promise<void>(resolve=>{started=resolve;}),sampler=jest.fn((signal:AbortSignal)=>new Promise<unknown>((resolve,reject)=>{started();signal.addEventListener('abort',()=>reject(signal.reason),{once:true});}));
  const service=new OperationalAlertsService(db,config,{} as PermissionsService,sampler),claim=jest.spyOn(service,'acquire').mockImplementation(async(sourceId,ownerId)=>({sourceId,ownerId,fencingToken:1}));
  const scan=service.scan();expect(service.scan()).toBe(scan);await began;await service.onModuleDestroy();await scan;expect(sampler).toHaveBeenCalledTimes(1);expect(sampler.mock.calls[0][0].aborted).toBe(true);expect(service.status().errorCode).toBeNull();expect(query).toHaveBeenCalledTimes(1);expect(query.mock.calls[0][0]).toContain('ownerId=@1');expect(query.mock.calls[0][1][0]).toBe('shutdown-fixture');expect(query.mock.calls[0][1][1]).toBe(claim.mock.calls[0][1]);await service.scan();expect(sampler).toHaveBeenCalledTimes(1);
 },5000);
});
