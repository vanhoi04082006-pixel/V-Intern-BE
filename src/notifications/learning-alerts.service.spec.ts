import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { LearningAlertsService } from './learning-alerts.service';
import { DomainWorkers } from '../operations/domain-workers.service';

describe('learning alert worker lifecycle', () => {
  function worker(settings: Record<string, unknown> = {}) {
    const query = jest.fn().mockResolvedValue([]);
    const controls = { register: jest.fn(), observe: jest.fn(), canPoll: jest.fn().mockResolvedValue(true), beforeClaim: jest.fn().mockResolvedValue(true) };
    const service = new LearningAlertsService({ query, transaction: (work: (em: object) => unknown) => work({}) } as unknown as DataSource, new ConfigService(settings), controls as unknown as DomainWorkers);
    return { service, query, controls };
  }
  it.each([{ NODE_ENV: 'test' }, { LEARNING_ALERTS_ENABLED: 'false' }])('does not start a disabled worker: %o', settings => {
    const { service, query } = worker(settings); service.onApplicationBootstrap();
    expect(service.status().enabled).toBe(false); expect(query).not.toHaveBeenCalled(); service.onModuleDestroy();
  });
  it.each([[1, 30], [99999, 3600], ['invalid', 60]])('bounds interval %s to %s seconds', (value, expected) => {
    expect(worker({ LEARNING_ALERTS_INTERVAL_SECONDS: value }).service.status().intervalSeconds).toBe(expected);
  });
  it('skips an overlapping scan and records only safe outcome/error metadata', async () => {
    const { service, query } = worker(); let release!: (value: unknown[]) => void;
    query.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const pending = service.scan(); expect(service.status().running).toBe(true);
    await new Promise(resolve => setImmediate(resolve));
    expect(await service.scan()).toMatchObject({ busy: true, processed: 0 }); expect(query).toHaveBeenCalledTimes(1);
    release([]); await pending;
    expect(service.status()).toMatchObject({ running: false, lastErrorCode: null, lastResult: { processed: 0 } });
    query.mockRejectedValueOnce(new Error('private database connection detail'));
    await expect(service.scan()).rejects.toThrow('private database');
    expect(service.status().lastErrorCode).toBe('LEARNING_ALERT_SCAN_FAILED');
    expect(JSON.stringify(service.status())).not.toContain('private database');
    await service.scan(); expect(service.status().lastErrorCode).toBeNull();
  });
  it('reports a paused scan without enumerating events or losing its previous result', async () => {
    const { service, query, controls } = worker({ NODE_ENV: 'test' });
    controls.canPoll.mockResolvedValue(false);
    expect(await service.scan()).toMatchObject({ paused: true, processed: 0, created: 0 });
    expect(query).not.toHaveBeenCalled();
    expect(service.status().lastResult).toMatchObject({ paused: true, processed: 0 });
    await service.onModuleDestroy();
    expect(await service.scan()).toMatchObject({ busy: true, processed: 0 });
    expect(controls.observe).toHaveBeenLastCalledWith('learning_alerts', 0, true);
  });
  it('rechecks admission inside the dispatch transaction and counts only evaluated units', async () => {
    const { service, query, controls } = worker({ NODE_ENV: 'test' });
    query.mockResolvedValue([{ eventKey: 'a' }, { eventKey: 'b' }]);
    controls.beforeClaim.mockResolvedValue(false);
    expect(await service.scan()).toMatchObject({ paused: true, processed: 0, created: 0, muted: 0 });
    expect(controls.beforeClaim).toHaveBeenCalledTimes(1);
  });
  it('drains a dispatch transaction at shutdown and skips the next candidate', async () => {
    let release!: (rows: object[]) => void;
    const controls = { register: jest.fn(), observe: jest.fn(), canPoll: jest.fn().mockResolvedValue(true), beforeClaim: jest.fn().mockResolvedValue(true) };
    const query = jest.fn(() => new Promise<object[]>(resolve => { release = resolve; }));
    const db = { query: jest.fn().mockResolvedValue([{ eventKey: 'a', userId: 'u' }, { eventKey: 'b', userId: 'u' }]), transaction: (work: (em: object) => unknown) => work({ query }) };
    const service = new LearningAlertsService(db as unknown as DataSource, new ConfigService({ NODE_ENV: 'test' }), controls as unknown as DomainWorkers);
    const pending = service.scan();
    await new Promise(resolve => setImmediate(resolve));
    expect(query).toHaveBeenCalledTimes(1);
    const stopping = service.onModuleDestroy();
    release([{ eventKey: 'a' }]);
    expect(await pending).toMatchObject({ processed: 1, created: 0, muted: 0 });
    await stopping;
    expect(controls.beforeClaim).toHaveBeenCalledTimes(1);
    expect(controls.observe).toHaveBeenLastCalledWith('learning_alerts', 0, true);
  });
});
