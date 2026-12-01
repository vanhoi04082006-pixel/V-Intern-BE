import { ConfigService } from '@nestjs/config';
import { AiExecutionService } from './ai-execution.service';
import type { AiLedgerPort, AttemptReservation } from './execution-contracts';

describe('unified invocation envelope', () => {
  const metered = { AI_EXECUTION_MODE: 'enforce', AI_EXECUTION_RATE_CARD_JSON: JSON.stringify({version:'synthetic-v1',unit:'operator_credit',rates:{'fixture:fixture-model':{inputMicrosPerMillion:'1000000',outputMicrosPerMillion:'1000000'}}}) };
  const input = () => ({ feature: 'synthetic.fixture', userId: '00000000-0000-4000-8000-000000000001', resourceType: 'fixture', resourceId: 'fixture-1', promptVersion: 'fixture-v1', request: { task: 'fixture', systemPrompt: 'Synthetic instruction.', input: { value: 'synthetic' }, schemaName: 'fixture', validate: (raw: unknown) => raw, modelOptions: { maxOutputTokens: 10 } } });
  const provider = { provider: 'fixture', model: 'fixture-model', phase: 'initial' as const };
  const response = { data: {}, provider: 'fixture', model: 'fixture-model', inputTokens: 2, outputTokens: 1, latencyMs: 1 };
  it('uses the same root across repair/context generation and rejects cumulative attempt overrun before dispatch', async () => {
    const service = new AiExecutionService(new ConfigService({ AI_EXECUTION_MAX_ATTEMPTS: 2 }));
    const invocation = input(), envelope = await service.prepare(invocation);
    expect(await service.prepare({ ...invocation, execution: envelope, promptVersion: 'fixture-v1-repair1' })).toBe(envelope);
    const call = jest.fn().mockResolvedValue(response);
    await service.attempt(envelope, provider, invocation.request, call);
    await service.attempt(envelope, { ...provider, phase: 'repair' }, invocation.request, call);
    await expect(service.attempt(envelope, provider, invocation.request, call)).rejects.toMatchObject({ code: 'AI_PROVIDER_BUDGET' });
    expect(call).toHaveBeenCalledTimes(2);
  });
  it('never treats unknown provider billing as zero or releases its reservation on timeout', async () => {
    const unknown = jest.fn(), release = jest.fn(), settle = jest.fn();
    const ledger = { mode: 'enforce', open: jest.fn().mockResolvedValue(undefined), reserve: jest.fn().mockResolvedValue({ attemptId: 'a', reservationId: 'r', generation: 1 } as AttemptReservation), dispatch: jest.fn(), unknown, release, settle, assertActive: jest.fn() } as unknown as AiLedgerPort;
    const service = new AiExecutionService(new ConfigService(metered), ledger);
    const invocation = input(), envelope = await service.prepare(invocation);
    await expect(service.attempt(envelope, provider, invocation.request, async () => { throw Error('synthetic connection lost'); })).rejects.toThrow('synthetic connection lost');
    expect(unknown).toHaveBeenCalledTimes(1); expect(release).not.toHaveBeenCalled(); expect(settle).not.toHaveBeenCalled();
  });
  it('records usage even when domain validation failed after provider reported tokens', async () => {
    const settle = jest.fn(), unknown = jest.fn();
    const ledger = { mode: 'enforce', open: jest.fn(), reserve: jest.fn().mockResolvedValue({ attemptId: 'a', reservationId: 'r', generation: 1 }), dispatch: jest.fn(), settle, unknown, assertActive: jest.fn() } as unknown as AiLedgerPort;
    const service = new AiExecutionService(new ConfigService(metered), ledger);
    const invocation = input(), envelope = await service.prepare(invocation);
    await expect(service.attempt(envelope, provider, invocation.request, async (request) => { request.observeUsage?.({ inputTokens: 5, outputTokens: 3 }); throw Error('synthetic invalid output'); })).rejects.toThrow('synthetic invalid output');
    expect(settle).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ inputTokens: 5, outputTokens: 3 }), expect.any(String));
    expect(unknown).not.toHaveBeenCalled();
  });
  it('rejects already cancelled or expired roots before any outbound request', async () => {
    const service = new AiExecutionService(new ConfigService()); const invocation = input(), envelope = await service.prepare(invocation); const call = jest.fn();
    envelope.controller.abort();
    await expect(service.attempt(envelope, provider, invocation.request, call)).rejects.toBeDefined(); expect(call).not.toHaveBeenCalled();
  });
  it('checks PDF/payload bytes independently of approximate token counts', async () => {
    const service = new AiExecutionService(new ConfigService({ AI_EXECUTION_MAX_PAYLOAD_BYTES: 512 }));const invocation = input(),envelope = await service.prepare(invocation);const call=jest.fn();
    await expect(service.attempt(envelope,provider,{...invocation.request,document:{mimeType:'application/pdf',data:Buffer.alloc(1024)}},call)).rejects.toMatchObject({code:'AI_PROVIDER_BUDGET'});expect(call).not.toHaveBeenCalled();
  });
  it('bounds even a provider implementation that ignores abort, retaining unknown usage and releasing its local slot',async()=>{
    jest.useFakeTimers();
    try{
      const service=new AiExecutionService(new ConfigService({AI_EXECUTION_DEADLINE_MS:20,AI_EXECUTION_CONCURRENCY:1})),invocation=input(),root=await service.prepare(invocation);
      const call=jest.fn(()=>new Promise<never>(()=>undefined));
      const pending=service.attempt(root,provider,invocation.request,call);const rejected=expect(pending).rejects.toBeDefined();
      await jest.advanceTimersByTimeAsync(25);await rejected;expect(call).toHaveBeenCalledTimes(1);expect(root.counters.heldTokens).toBeGreaterThan(0);
      const next=await service.prepare(input());await expect(service.attempt(next,provider,invocation.request,async()=>response)).resolves.toMatchObject({provider:'fixture'});
    }finally{jest.useRealTimers();}
  });
  it('accepts a valid five MiB PDF without treating raw file bytes as one million text tokens',async()=>{
    const service=new AiExecutionService(new ConfigService()),invocation=input(),root=await service.prepare(invocation);
    const operation=jest.fn().mockResolvedValue(response);
    await service.attempt(root,provider,{...invocation.request,document:{mimeType:'application/pdf',data:Buffer.alloc(5*1024*1024),pageCount:10}},operation);
    expect(operation).toHaveBeenCalledTimes(1);
  });
});
