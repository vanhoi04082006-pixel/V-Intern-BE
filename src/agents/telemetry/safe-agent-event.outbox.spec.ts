import { ConfigService } from '@nestjs/config';
import { AgentStateStore } from '../runtime/agent-state.store';
import { SafeAgentEventOutbox } from './safe-agent-event.outbox';
import { DomainWorkers } from '../../operations/domain-workers.service';

const runId = 'a9b114d7-54ec-4dba-9b65-00893ef47a47';
const enabled = { AGENT_LANGSMITH_ENABLED: 'true', LANGSMITH_API_KEY: 'fake-key', LANGSMITH_ENVIRONMENT: 'test', LANGSMITH_PROJECT_TEST: 'vintern-test' };

describe('safe SQL diagnostic outbox', () => {
  it('stops export claims at both pre-poll and transactional control boundaries', async () => {
    const query = jest.fn(), transaction = jest.fn(async (work: (em: object) => unknown) => work({ query }));
    const workers = { register: jest.fn(), canPoll: jest.fn().mockResolvedValue(false), beforeClaim: jest.fn().mockResolvedValue(false) };
    const outbox = new SafeAgentEventOutbox({ db: { query, transaction } } as unknown as AgentStateStore, new ConfigService(enabled), workers as unknown as DomainWorkers);
    expect(await outbox.claim()).toEqual([]); expect(transaction).not.toHaveBeenCalled();
    workers.canPoll.mockResolvedValue(true);
    expect(await outbox.claim()).toEqual([]); expect(transaction).toHaveBeenCalledTimes(1); expect(query).not.toHaveBeenCalled();
    expect(workers.beforeClaim).toHaveBeenCalledWith(expect.objectContaining({ query }), 'telemetry_export');
  });
  it('keeps the original insert shape and needs no migration while export is disabled', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const outbox = new SafeAgentEventOutbox({ db: { query } } as unknown as AgentStateStore, new ConfigService({}));
    await outbox.record(runId, 'started', { actorId: 'PRIVATE-CANARY', steps: 1 });
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toBe('INSERT INTO agent_events(id,runId,eventType,metadataJson) VALUES(@0,@1,@2,@3)');
    expect(JSON.parse(query.mock.calls[0][1][3])).toEqual({ steps: 1 });
  });

  it('fails open for missing migration or SQL failure and exposes only aggregate degradation', async () => {
    const query = jest.fn().mockRejectedValue(Error('PRIVATE-CANARY'));
    const outbox = new SafeAgentEventOutbox({ db: { query } } as unknown as AgentStateStore, new ConfigService(enabled));
    await expect(outbox.record(runId, 'model', { model: 'gemini-2.5-flash' })).resolves.toBeUndefined();
    expect(outbox.metrics.snapshot().sqlFailures).toBeGreaterThan(0);
    expect(JSON.stringify(outbox.metrics.snapshot())).not.toContain('PRIVATE-CANARY');
  });

  it('counts queue cap drops without dispatching an unpersisted event', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce([{ agentId: 'cv-analyst', promptVersion: 'business-cv-analyst-v1', policyVersion: 'business-agent-v1', createdAt: new Date(), requestId: runId, executionId: runId }])
      .mockResolvedValueOnce([{ accepted: false }]);
    const outbox = new SafeAgentEventOutbox({ db: { query } } as unknown as AgentStateStore, new ConfigService(enabled));
    await outbox.record(runId, 'model', { model: 'gemini-2.5-flash' });
    expect(outbox.metrics.snapshot().droppedCapacity).toBe(1);
    expect(JSON.stringify(query.mock.calls)).not.toContain('apiKey');
  });

  it('uses generation and owner fencing for acknowledgements and bounded retry state', async () => {
    const query = jest.fn().mockResolvedValue([{ changed: 0 }]);
    const outbox = new SafeAgentEventOutbox({ db: { query } } as unknown as AgentStateStore, new ConfigService(enabled));
    const lease = { id: runId, owner: runId, generation: 7, attempts: 8 } as Parameters<SafeAgentEventOutbox['ack']>[0];
    expect(await outbox.ack(lease)).toBe(false);
    expect(query.mock.calls[0][0]).toContain('exportGeneration=@2');
    expect(query.mock.calls[0][1].slice(0, 3)).toEqual([runId, runId, 7]);
    await outbox.retry(lease, 'HTTP_500');
    expect(query.mock.calls[1][0]).toContain('exportGeneration=@2');
    expect(query.mock.calls[1][0]).toContain("'dead'");
  });
});
