import { ConfigService } from '@nestjs/config';
import { AgentRuntimeService } from './agent-runtime.service';
import { AgentStateStore } from './agent-state.store';
import { KnowledgeAgentTools } from './knowledge-agent.tools';
import { AiService } from '../../ai/ai.service';
import { AgentTelemetry } from './agent-telemetry.service';
import { DomainWorkers } from '../../operations/domain-workers.service';
import { knowledgeAssistant } from '../definitions/knowledge-assistant.definition';

describe('knowledge runtime operational boundary', () => {
  function setup() {
    const state = { get: jest.fn().mockResolvedValue({ id: 'run', agentId: knowledgeAssistant.id, agentVersion: knowledgeAssistant.version, promptVersion: knowledgeAssistant.promptVersion, policyVersion: knowledgeAssistant.policyVersion, inputJson: JSON.stringify({ question: 'Explain Git' }) }), claim: jest.fn(), recoverable: jest.fn().mockResolvedValue([{ actorId: 'actor', id: 'run' }]) };
    const controls = { register: jest.fn(), observe: jest.fn(), canPoll: jest.fn().mockResolvedValue(false), beforeClaim: jest.fn() };
    const service = new AgentRuntimeService(state as unknown as AgentStateStore, { authorize: jest.fn() } as unknown as KnowledgeAgentTools, { routingPolicy: () => undefined } as unknown as AiService, {} as AgentTelemetry, new ConfigService({ NODE_ENV: 'test' }), controls as unknown as DomainWorkers);
    return { service, state, controls };
  }
  it('does not acquire a lease for an explicit execution while paused', async () => {
    const { service, state } = setup();
    await expect(service.execute('actor', 'run')).rejects.toThrow('AGENT_WORKER_PAUSED');
    expect(state.claim).not.toHaveBeenCalled();
  });
  it('retains deadline maintenance while paused and prevents recovery after shutdown', async () => {
    const { service, state } = setup();
    await service.recover(); expect(state.recoverable).toHaveBeenCalledTimes(1); expect(state.get).not.toHaveBeenCalled();
    await service.onModuleDestroy(); await service.recover();
    expect(state.recoverable).toHaveBeenCalledTimes(1);
    await expect(service.execute('actor', 'run')).rejects.toThrow('AGENT_WORKER_STOPPING');
  });
  it('bounds local execution to four graphs before asynchronous claim work', async () => {
    const { service, state, controls } = setup(); controls.canPoll.mockResolvedValue(true);
    const rejectors: Array<(reason: Error) => void> = [];
    state.claim.mockImplementation(() => new Promise((_resolve, reject) => { rejectors.push(reject); }));
    const work = ['a','b','c','d'].map(id => service.execute('actor', id));
    await new Promise(resolve => setImmediate(resolve));
    expect(state.claim).toHaveBeenCalledTimes(4);
    await expect(service.execute('actor', 'e')).rejects.toThrow('AGENT_WORKER_BUSY');
    rejectors.forEach(reject => reject(Error('AGENT_LEASE_LOST')));
    expect((await Promise.allSettled(work)).every(result => result.status === 'rejected')).toBe(true);
    expect(controls.observe).toHaveBeenLastCalledWith('knowledge_recovery', 0, false);
  });
  it('drains an admitted claim and rejects overlapping local execution during shutdown', async () => {
    const { service, state, controls } = setup(); controls.canPoll.mockResolvedValue(true);
    let rejectClaim!: (reason: Error) => void;
    state.claim.mockImplementation(() => new Promise((_resolve, reject) => { rejectClaim = reject; }));
    const pending = service.execute('actor', 'run');
    await new Promise(resolve => setImmediate(resolve));
    await expect(service.execute('actor', 'RUN')).rejects.toThrow('AGENT_RUN_BUSY');
    let stopped = false; const stopping = service.onModuleDestroy().then(() => { stopped = true; });
    await new Promise(resolve => setImmediate(resolve)); expect(stopped).toBe(false);
    rejectClaim(Error('AGENT_LEASE_LOST'));
    await expect(pending).rejects.toThrow('AGENT_LEASE_LOST'); await stopping;
    expect(controls.observe).toHaveBeenLastCalledWith('knowledge_recovery', 0, true);
  });
});
