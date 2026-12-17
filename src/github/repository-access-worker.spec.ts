import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { RepositoryAccessWorker } from './repository-access.worker';
import { RepositoryAccessQueue } from './repository-access.queue';
import { GithubClient } from './github-client';
import { GithubInvitationsService } from './github-invitations.service';
import { GithubRepositoryAccountService } from './github-repository-account.service';
import { DomainWorkers } from '../operations/domain-workers.service';

it('registers repository access configuration, fails closed on operational SQL loss and stops future claims',async()=>{
 const controls={register:jest.fn(),observe:jest.fn(),canPoll:jest.fn().mockRejectedValue(Error('Synthetic SQL outage'))};
 const claim=jest.fn();
 const worker=new RepositoryAccessWorker({} as DataSource,{claim} as unknown as RepositoryAccessQueue,{} as GithubClient,{} as GithubInvitationsService,{} as GithubRepositoryAccountService,new ConfigService({NODE_ENV:'test',REPOSITORY_ACCESS_WORKER_ENABLED:'false'}),controls as unknown as DomainWorkers);
 expect(controls.register).toHaveBeenCalledWith('repository_access',false,1);
 expect(await worker.tick()).toMatchObject({processed:0,failed:true});expect(claim).not.toHaveBeenCalled();expect(controls.observe).toHaveBeenLastCalledWith('repository_access',0,false);
 await worker.onModuleDestroy();expect(await worker.tick()).toMatchObject({processed:0});expect(claim).not.toHaveBeenCalled();
});
