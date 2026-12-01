import { IntakeAgents } from './intake-agents.service';
import { AiService } from '../ai/ai.service';
import type {AiInvocation}from'../ai/ai-invocation';
import {AiExecutionService}from'../ai/execution/ai-execution.service';
import {ConfigService}from'@nestjs/config';

describe('CV Agent citation recovery', () => {
  it('shares the exact execution root across the manual CV citation repair',async()=>{
    const execution=new AiExecutionService(new ConfigService()),roots:unknown[]=[],values=[invalid,selected];
    const generate=jest.fn(async(params:AiInvocation<unknown>)=>{roots.push(await execution.prepare(params));return {data:params.request.validate(values.shift()),run:{id:'fixture-run'}};});
    const agent=new IntakeAgents({generateStructuredWithRun:generate}as unknown as AiService);
    await expect(agent.analyze('actor','application',1,segments)).resolves.toEqual(valid);
    expect(generate).toHaveBeenCalledTimes(2);expect(roots[1]).toBe(roots[0]);
  });
  const segments = [{ ref: 'page:1', text: 'Built React applications with TypeScript.' }];
  const valid = { confidence: 0.8, missing: [], facts: [{ skill: 'React', ref: 'page:1', quote: segments[0].text }] };
  const selected = { confidence: 0.8, missing: [], facts: [{ skill: 'React', evidenceIndex: 0 }] };
  const invalid = { ...selected, facts: [{ skill: 'SQL', evidenceIndex: 42 }] };
  const setup = (values: unknown[]) => {
    const generate = jest.fn().mockImplementation(async params => {
      const value = values.shift();
      if (value instanceof Error) throw value;
      return { data: params.request.validate(value) };
    });
    return { generate, agent: new IntakeAgents({ generateStructuredWithRun: generate } as unknown as AiService) };
  };
  it('asks the real Agent again once after an unsupported citation, preserving source and workflow attempt', async () => {
    const { agent, generate } = setup([invalid, selected]);
    await expect(agent.analyze('actor', 'application', 4, segments, 2)).resolves.toEqual(valid);
    expect(generate).toHaveBeenCalledTimes(2);
    const first = generate.mock.calls[0][0], repaired = generate.mock.calls[1][0];
    expect(first.request.input.evidence).toEqual([{ text: segments[0].text, evidenceIndex: 0 }]);
    expect(repaired.request.input.evidence).toEqual(first.request.input.evidence);
    expect(repaired.request.input.processingAttempt).toBe(2);
    expect(repaired.request.input.citationRepairAttempt).toBe(1);
    expect(repaired.request.systemPrompt).toContain('Lần trước sai schema');
    expect(JSON.stringify(repaired.request.input)).not.toContain('SQL');
    expect(repaired.promptVersion).toBe('cv-analysis-v3');
  });
  it('fails closed after a second unsupported citation without filtering, inventing or accepting facts', async () => {
    const { agent, generate } = setup([invalid, invalid, selected]);
    await expect(agent.analyze('actor', 'application', 1, segments)).rejects.toThrow('CV_EVIDENCE_INVALID');
    expect(generate).toHaveBeenCalledTimes(2);
  });
  it('does not repeat a valid extraction', async () => {
    const { agent, generate } = setup([selected]);
    await expect(agent.analyze('actor', 'application', 1, segments)).resolves.toEqual(valid);
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it('resolves citations from numbered source lines instead of requiring the model to copy Unicode text', async () => {
    const source = [{ ref: 'page:1', text: 'KỸ NĂNG\nReact và TypeScript cho giao diện.' }];
    const model = { confidence: 0.9, missing: [], facts: [{ skill: 'React', evidenceIndex: 1 }] };
    const { agent, generate } = setup([model]);
    await expect(agent.analyze('actor', 'application', 1, source)).resolves.toEqual({
      confidence: 0.9, missing: [], facts: [{ skill: 'React', ref: 'page:1', quote: 'React và TypeScript cho giao diện.' }],
    });
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it('requests low thinking for the three intake stages without increasing their output cap', async () => {
    const slotId = '00000000-0000-4000-8000-000000000001';
    const { agent, generate } = setup([
      selected,
      { roleCode: 'frontend', factIndexes: [0], confidence: 0.8, reason: 'React applications is direct evidence.' },
      { slotId, reason: 'First available open slot.' },
    ]);

    await agent.analyze('actor', 'application', 1, segments);
    await agent.match('actor', 'application', 1, valid, [{ code: 'frontend', name: 'Frontend', requiredSkillsJson: '["React"]', description: 'Build web interfaces.' }]);
    await agent.coordinate('actor', 'application', 1, 'frontend', [{ id: slotId, startsAt: new Date('2026-11-17T02:00:00Z'), endsAt: new Date('2026-11-17T03:00:00Z'), timezone: 'Asia/Bangkok', credentialsLeadMinutes: 15, minimumPreparationMinutes: 30 }]);

    expect(generate.mock.calls.map(([params]) => params.feature)).toEqual(['cv-analysis', 'cv-role-match', 'interview-coordination']);
    for (const [params] of generate.mock.calls) {
      expect(params.request.modelOptions).toEqual({ temperature: 0.1, maxOutputTokens: params.feature === 'cv-analysis' ? 2000 : 6000, thinkingLevel: 'low' });
    }
  });
  it('does not add another retry for a provider or authorization error', async () => {
    const { agent, generate } = setup([new Error('AGENT_SCOPE_DENIED'), selected]);
    await expect(agent.analyze('actor', 'application', 1, segments)).rejects.toThrow('AGENT_SCOPE_DENIED');
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it('repairs an invalid role match once without changing its facts or candidate roles', async () => {
    const roles = [{ code: 'frontend', name: 'Frontend', requiredSkillsJson: '["React"]', description: 'Build web interfaces.' }];
    const result = { roleCode: 'frontend', factIndexes: [0], confidence: 0.8, reason: 'React applications is direct evidence.' };
    const { agent, generate } = setup([{ ...result, factIndexes: [1], confidence: 80 }, result]);
    await expect(agent.match('actor', 'application', 4, valid, roles, 2)).resolves.toEqual(result);
    expect(generate).toHaveBeenCalledTimes(2);
    const [first, repair] = generate.mock.calls.map(([call]) => call.request);
    expect(repair.input).toMatchObject({ facts: valid, roles: first.input.roles, processingAttempt: 2, matchRepairAttempt: 1 });
    expect(first.outputSchema.properties.roleCode.enum).toEqual(['frontend', null]);
    expect(first.outputSchema.properties.factIndexes.items).toMatchObject({ minimum: 0, maximum: 0 });
    expect(first.outputSchema.properties.confidence).toMatchObject({ minimum: 0, maximum: 1 });
    expect(repair.systemPrompt).toContain('0 đến 1');
  });
  it('uses the server schema limits and repairs an invalid evidence index once', async () => {
    const invalidIndex = { ...selected, facts: [{ skill: 'CSS3', evidenceIndex: -1 }] };
    const { agent, generate } = setup([invalidIndex, selected]);
    await expect(agent.analyze('actor', 'application', 1, segments)).resolves.toEqual(valid);
    const schema = generate.mock.calls[0][0].request.outputSchema;
    expect(schema.properties.facts.items.properties.evidenceIndex).toMatchObject({ minimum: 0 });
    expect(schema.properties.facts.maxItems).toBe(40);
    expect(schema.properties.confidence).toMatchObject({ minimum: 0, maximum: 1 });
    expect(generate).toHaveBeenCalledTimes(2);
  });
});
