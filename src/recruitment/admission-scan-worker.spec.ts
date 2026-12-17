import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { InterviewAdmissionsService } from './interview-admissions.service';
import { DomainWorkers } from '../operations/domain-workers.service';
it('pauses the background no-show scan before any CV mutation and prevents new scans during shutdown',async()=>{
 const controls={register:jest.fn(),observe:jest.fn(),canPoll:jest.fn().mockResolvedValue(false)},query=jest.fn();
 const service=new InterviewAdmissionsService({query} as unknown as DataSource,new ConfigService({NODE_ENV:'test',APPLICATION_WORKER_ENABLED:'false'}),controls as unknown as DomainWorkers);
 expect(controls.register).toHaveBeenCalledWith('admission_no_show',false,1);expect(await service.sweep()).toBe(0);expect(query).not.toHaveBeenCalled();await service.onModuleDestroy();expect(await service.sweep()).toBe(0);expect(query).not.toHaveBeenCalled();
});
