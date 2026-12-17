import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { GithubRepositoriesService } from './github-repositories.service';
import { GithubRepositorySyncService } from './github-repository-sync.service';
import { DomainWorkers } from '../operations/domain-workers.service';

describe('automatic repository synchronization', () => {
  it('processes a bounded session batch and continues after one failure', async () => {
    const query = jest.fn(async (_sql: string) => [{ id: 's1', leadInstructorId: 't1' }, { id: 's2', leadInstructorId: 't2' }]);
    const provision = jest.fn().mockRejectedValueOnce(new Error('Provider unavailable')).mockResolvedValueOnce({});
    const controls={register:jest.fn(),observe:jest.fn(),canPoll:jest.fn().mockResolvedValue(true),beforeClaim:jest.fn().mockResolvedValue(true)};
    const sync = new GithubRepositorySyncService({ query,transaction:(work:(em:object)=>unknown)=>work({}) } as unknown as DataSource, { provision } as unknown as GithubRepositoriesService, new ConfigService({ NODE_ENV: 'test' }),controls as unknown as DomainWorkers);
    await sync.tick();
    expect(query.mock.calls[0][0]).toContain('TOP(3)');
    expect(provision.mock.calls).toEqual([['s1', 't1'], ['s2', 't2']]);
  });
  it('stops before provision when paused and prevents later units after shutdown',async()=>{
    const controls={register:jest.fn(),observe:jest.fn(),canPoll:jest.fn().mockResolvedValue(false),beforeClaim:jest.fn()},query=jest.fn(),provision=jest.fn();
    const sync=new GithubRepositorySyncService({query} as unknown as DataSource,{provision} as unknown as GithubRepositoriesService,new ConfigService({NODE_ENV:'test'}),controls as unknown as DomainWorkers);
    await sync.tick();expect(query).not.toHaveBeenCalled();expect(provision).not.toHaveBeenCalled();await sync.onModuleDestroy();await sync.tick();expect(provision).not.toHaveBeenCalled();
  });
  it('drains an admitted provision but does not admit the next session during shutdown', async () => {
    let release!: () => void;
    const controls = { register: jest.fn(), observe: jest.fn(), canPoll: jest.fn().mockResolvedValue(true), beforeClaim: jest.fn().mockResolvedValue(true) };
    const provision = jest.fn(() => new Promise<void>(resolve => { release = resolve; }));
    const db = { query: jest.fn().mockResolvedValue([{ id: 's1', leadInstructorId: 't1' }, { id: 's2', leadInstructorId: 't2' }]), transaction: (work: (em: object) => unknown) => work({}) };
    const sync = new GithubRepositorySyncService(db as unknown as DataSource, { provision } as unknown as GithubRepositoriesService, new ConfigService({ NODE_ENV: 'test' }), controls as unknown as DomainWorkers);
    const pending = sync.tick();
    await new Promise(resolve => setImmediate(resolve));
    expect(provision).toHaveBeenCalledTimes(1);
    const stopping = sync.onModuleDestroy();
    release();
    await Promise.all([pending, stopping]);
    expect(provision).toHaveBeenCalledTimes(1);
    expect(controls.beforeClaim).toHaveBeenCalledTimes(1);
    expect(controls.observe).toHaveBeenLastCalledWith('repository_sync', 0, true);
  });
});
