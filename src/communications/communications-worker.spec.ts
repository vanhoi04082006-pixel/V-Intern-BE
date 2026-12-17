import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { CommunicationsService } from './communications.service';
import { MailTransport } from './mail-transport';
import { DomainWorkers } from '../operations/domain-workers.service';

it('registers its real startup configuration and refuses a new claim when operational SQL is unavailable',async()=>{
 const controls={register:jest.fn(),observe:jest.fn(),canPoll:jest.fn().mockRejectedValue(Error('Synthetic control SQL unavailable')),beforeClaim:jest.fn()};
 const query=jest.fn().mockResolvedValue([]),send=jest.fn();
 const service=new CommunicationsService({query} as unknown as DataSource,new ConfigService({NODE_ENV:'test',MAIL_WORKER_ENABLED:'false'}),{configured:()=>true,send} as unknown as MailTransport,controls as unknown as DomainWorkers);
 expect(controls.register).toHaveBeenCalledWith('mail',false,1);
 await expect(service.tick(new Date('2026-12-04T00:00:00Z'))).rejects.toThrow('Synthetic control SQL unavailable');
 expect(send).not.toHaveBeenCalled();expect(query.mock.calls.some(([sql])=>String(sql).includes('WITH due'))).toBe(false);
 expect(controls.observe).toHaveBeenLastCalledWith('mail',0,false);
 await service.onModuleDestroy();expect(await service.tick()).toBe(0);
});
