import {ConfigService} from '@nestjs/config';
import {DataSource,QueryFailedError} from 'typeorm';
import {InterviewService} from './interview.service';
import type {RecruitmentService} from './recruitment.service';
it('reports a rolled-back SQL deadlock as an explicit conflict without replaying interview creation',async()=>{
 const transaction=jest.fn().mockRejectedValue(new QueryFailedError('Synthetic SQL template',[],Object.assign(Error('Synthetic victim'),{number:1205})));
 const service=new InterviewService(new ConfigService(),{} as RecruitmentService,{transaction} as unknown as DataSource);
 await expect(service.start('synthetic-user',{})).rejects.toMatchObject({response:{code:'INTERVIEW_ADMISSION_CONFLICT'},status:409});
 expect(transaction).toHaveBeenCalledTimes(1);
});
it('does not hide unknown database failures as an admission conflict or retry a mutation',async()=>{
 const failure=new QueryFailedError('Synthetic SQL template',[],Object.assign(Error('Synthetic failure'),{number:50001})),transaction=jest.fn().mockRejectedValue(failure);
 const service=new InterviewService(new ConfigService(),{} as RecruitmentService,{transaction} as unknown as DataSource);
 await expect(service.start('synthetic-user',{})).rejects.toBe(failure);expect(transaction).toHaveBeenCalledTimes(1);
});
