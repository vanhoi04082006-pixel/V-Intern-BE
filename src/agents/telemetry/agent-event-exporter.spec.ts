import { AgentEventExporter } from './agent-event-exporter';
import { ExportLease, SafeAgentEventOutbox } from './safe-agent-event.outbox';
import { LangSmithEventTransport } from './langsmith-event.transport';
import { AgentTelemetryMetrics } from './agent-telemetry.metrics';

const eventId = '22b7e67b-26bb-4eea-ad15-cdc833141ae4';
const runId = 'a9b114d7-54ec-4dba-9b65-00893ef47a47';
const row = (): ExportLease => ({ id: eventId, runId, sequence: 2, generation: 1, attempts: 1,
  owner: runId, environment: 'test', project: 'vintern-test', createdAt: new Date('2026-11-30T00:00:00Z'),
  rootCreatedAt: new Date('2026-11-30T00:00:00Z'), rootExported: true, eventType: 'model',
  payload: { schemaVersion: 1, eventId, workflowId: runId, requestId: runId, executionId: runId,
    spanId: eventId, kind: 'llm.completed', environment: 'test', featureId: 'cv-analyst', agentId: 'cv-analyst',
    domainPromptVersion: 'business-cv-analyst-v1', modelPolicyVersion: 'business-agent-v1' } });

describe('bounded outbox exporter', () => {
  function setup() {
    const metrics = new AgentTelemetryMetrics();
    const outbox = { enabled: true, metrics, options: { batchSize: 2, pollMs: 1000, shutdownMs: 30, deliveryTimeoutMs: 20 },
      claim: jest.fn().mockResolvedValue([row()]), ack: jest.fn().mockResolvedValue(true), retry: jest.fn().mockResolvedValue(true),
      release: jest.fn().mockResolvedValue(undefined), refreshMetrics: jest.fn().mockResolvedValue(undefined), observeWorker: jest.fn() };
    const transport = { deliver: jest.fn().mockResolvedValue(undefined) };
    const exporter = new AgentEventExporter(outbox as unknown as SafeAgentEventOutbox, transport as unknown as LangSmithEventTransport);
    return { metrics, outbox, transport, exporter };
  }

  it('acks only delivery success and does not overlap polling batches', async () => {
    const { exporter, transport, outbox, metrics } = setup();
    let deliver!: () => void;
    transport.deliver.mockImplementation(() => new Promise<void>(resolve => { deliver = resolve; }));
    const work = exporter.flushOnce();
    await Promise.resolve();
    await exporter.flushOnce();
    expect(outbox.claim).toHaveBeenCalledTimes(1);
    expect(outbox.ack).not.toHaveBeenCalled();
    deliver(); await work;
    expect(outbox.ack).toHaveBeenCalledWith(expect.objectContaining({ id: eventId, generation: 1 }));
    expect(metrics.snapshot().exported).toBe(1);
  });

  it.each([429, 500])('uses durable retry with only a safe error code for HTTP %s', async status => {
    const { exporter, transport, outbox, metrics } = setup();
    transport.deliver.mockRejectedValue(Object.assign(Error('PRIVATE-CANARY'), { status }));
    await expect(exporter.flushOnce()).resolves.toBeUndefined();
    expect(outbox.ack).not.toHaveBeenCalled();
    expect(outbox.retry).toHaveBeenCalledWith(expect.anything(), `HTTP_${status}`);
    expect(JSON.stringify(outbox.retry.mock.calls)).not.toContain('PRIVATE-CANARY');
    expect(metrics.snapshot().deliveryFailures).toBe(1);
  });

  it('does not ack after the lease generation has changed', async () => {
    const { exporter, outbox, metrics } = setup();
    outbox.ack.mockResolvedValue(false);
    await exporter.flushOnce();
    expect(metrics.snapshot().exported).toBe(0);
    expect(metrics.snapshot().staleAcknowledgements).toBe(1);
  });

  it('bounds a stalled transport and aborts it before durable retry', async () => {
    const { exporter, transport, outbox } = setup();
    let signal: AbortSignal | undefined;
    transport.deliver.mockImplementation((_row: ExportLease, abort: AbortSignal) => {
      signal = abort; return new Promise<void>(() => undefined);
    });
    await exporter.flushOnce();
    expect(signal?.aborted).toBe(true);
    expect(outbox.retry).toHaveBeenCalledWith(expect.anything(), 'EXPORT_TIMEOUT');
    expect(outbox.ack).not.toHaveBeenCalled();
  });

  it('stops claiming, cancels bounded in-flight work and releases its leases on shutdown', async () => {
    const { exporter, transport, outbox } = setup();
    transport.deliver.mockImplementation(() => new Promise<void>(() => undefined));
    const work = exporter.flushOnce();
    await Promise.resolve();
    await exporter.onModuleDestroy();
    await work;
    await exporter.flushOnce();
    expect(outbox.claim).toHaveBeenCalledTimes(1);
    expect(outbox.release).toHaveBeenCalledTimes(1);
    expect(outbox.ack).not.toHaveBeenCalled();
  });

  it('does not dispatch when SQL claim fails', async () => {
    const { exporter, transport, outbox } = setup();
    outbox.claim.mockRejectedValue(Error('PRIVATE-CANARY'));
    await expect(exporter.flushOnce()).resolves.toBeUndefined();
    expect(transport.deliver).not.toHaveBeenCalled();
  });
});
