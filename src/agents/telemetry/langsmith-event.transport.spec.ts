import { ConfigService } from '@nestjs/config';
import { LangSmithEventTransport } from './langsmith-event.transport';
import type { ExportLease } from './safe-agent-event.outbox';

const runId = 'a9b114d7-54ec-4dba-9b65-00893ef47a47';
const eventId = '22b7e67b-26bb-4eea-ad15-cdc833141ae4';
const config = new ConfigService({ AGENT_LANGSMITH_ENABLED: 'true', LANGSMITH_API_KEY: 'synthetic-key', LANGSMITH_ENVIRONMENT: 'test', LANGSMITH_PROJECT_TEST: 'vintern-test' });
const bodyText=(body:unknown)=>body instanceof Uint8Array?Buffer.from(body).toString('utf8'):String(body);
const row = (sequence: number): ExportLease => ({ id: eventId, runId, sequence, generation: 1, attempts: 1,
  owner: runId, environment: 'test', project: 'vintern-test', createdAt: new Date('2026-11-30T00:01:00Z'),
  rootCreatedAt: new Date('2026-11-30T00:00:00Z'), rootExported: sequence > 1, eventType: 'model',
  payload: { schemaVersion: 1, eventId, workflowId: runId, requestId: runId, executionId: runId,
    spanId: eventId, kind: 'llm.completed', environment: 'test', featureId: 'cv-analyst', agentId: 'cv-analyst',
    domainPromptVersion: 'business-cv-analyst-v1', modelPolicyVersion: 'business-agent-v1', inputTokens: 4,
    prompt: 'PRIVATE-CANARY', actorId: 'PRIVATE-CANARY', arbitrary: 'PRIVATE-CANARY' } });

describe('installed LangSmith SDK against a fake HTTP sink', () => {
  it('sends one bounded metadata-only request with stable parent/child ordering and no hidden SDK sampling', async () => {
    const bodies: Record<string, unknown>[] = [];
    const fake: typeof fetch = jest.fn(async (url, init) => {
      expect(String(url)).toBe('https://api.smith.langchain.com/runs');
      expect(init?.redirect).toBe('error');
      bodies.push(JSON.parse(bodyText(init?.body)) as Record<string, unknown>);
      return new Response(null, { status: 202 });
    });
    const transport = new LangSmithEventTransport(config, fake);
    const controller = new AbortController();
    await transport.deliver(row(1), controller.signal);
    await transport.deliver(row(2), controller.signal);
    expect(fake).toHaveBeenCalledTimes(2);
    expect(bodies[0]).toMatchObject({ id: runId, trace_id: runId, session_name: 'vintern-test', inputs: {} });
    expect(bodies[0]).not.toHaveProperty('parent_run_id');
    expect(bodies[1]).toMatchObject({ id: eventId, trace_id: runId, parent_run_id: runId, run_type: 'llm' });
    expect(String(bodies[1].dotted_order)).toMatch(new RegExp('^' + bodies[0].dotted_order + '\\.'));
    expect(JSON.stringify(bodies)).not.toContain('PRIVATE-CANARY');
    expect(JSON.stringify(bodies)).not.toContain('synthetic-key');
  });

  it.each([429, 500])('surfaces HTTP %s once without reading the untrusted remote body or internal retry', async status => {
    const cancel = jest.fn().mockResolvedValue(undefined);
    const text = jest.fn().mockRejectedValue(Error('Unbounded text must never be read'));
    const fake: typeof fetch = jest.fn(async () => ({ ok: false, status, body: { cancel }, text }) as unknown as Response);
    const transport = new LangSmithEventTransport(config, fake);
    await expect(transport.deliver(row(2), new AbortController().signal)).rejects.toMatchObject({ status });
    expect(fake).toHaveBeenCalledTimes(1);
    expect(text).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('closes a terminal workflow through an idempotent root update and preserves root duration',async()=>{
    const calls:Array<{url:string;method:string|undefined;body:Record<string,unknown>}>=[];
    const fake:typeof fetch=jest.fn(async(url,init)=>{calls.push({url:String(url),method:init?.method,body:JSON.parse(bodyText(init?.body))as Record<string,unknown>});return new Response(null,{status:202});});
    const transport=new LangSmithEventTransport(config,fake);
    await transport.deliver(row(1),new AbortController().signal);
    await transport.deliver({...row(3),eventType:'succeeded'},new AbortController().signal);
    expect(calls[0].body.start_time).toBe(row(1).rootCreatedAt.getTime());
    expect(calls[0].body).not.toHaveProperty('end_time');
    expect(calls[1]).toMatchObject({url:'https://api.smith.langchain.com/runs/'+runId,method:'PATCH'});
    expect(calls[1].body).toMatchObject({outputs:{kind:'workflow.completed'}});
    expect(calls[1].body.end_time).toBe(row(3).createdAt.getTime());
  });

  it('propagates the caller AbortSignal to the fake sink and rejects project/environment drift', async () => {
    const controller = new AbortController();
    const fake: typeof fetch = jest.fn(async (_url, init) => {
      expect(init?.signal).toBe(controller.signal);
      controller.abort();
      throw Object.assign(Error('Aborted synthetic request'), { name: 'AbortError' });
    });
    const transport = new LangSmithEventTransport(config, fake);
    await expect(transport.deliver(row(1), controller.signal)).rejects.toThrow();
    expect(fake).toHaveBeenCalledTimes(1);
    await expect(transport.deliver({ ...row(1), project: 'other-project' }, new AbortController().signal)).rejects.toThrow('Export unavailable');
    expect(fake).toHaveBeenCalledTimes(1);
  });
});
