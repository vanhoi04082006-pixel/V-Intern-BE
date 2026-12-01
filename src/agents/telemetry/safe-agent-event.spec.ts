import { buildSafeExportEvent, sampledWorkflow, exportDestination } from './safe-agent-event';
import { ConfigService } from '@nestjs/config';

const runId = 'a9b114d7-54ec-4dba-9b65-00893ef47a47';
const eventId = '22b7e67b-26bb-4eea-ad15-cdc833141ae4';
const context = { runId, eventId, event: 'model' as const, environment: 'test' as const, createdAt: new Date('2026-11-30T00:00:00Z'),
  agentId: 'cv-analyst', promptVersion: 'business-cv-analyst-v1', policyVersion: 'business-agent-v1', requestId: runId };

describe('safe export contract', () => {
  it('revalidates lineage and excludes private fields including evidence hashes', () => {
    const event = buildSafeExportEvent(context, { workflowId: runId, requestId: runId, attemptId: eventId, executionId: runId,
      model: 'gemini-2.5-flash', inputTokens: 4, outputTokens: 8, actorId: 'PRIVATE-CANARY', prompt: 'PRIVATE-CANARY',
      answer: 'PRIVATE-CANARY', source: 'PRIVATE-CANARY', error: new Error('PRIVATE-CANARY'), knowledgeHashes: ['a'.repeat(64)],
      featureId: 'PRIVATE-CANARY@example.test', domainPromptVersion: 'PRIVATE-CANARY', arbitrary: 'PRIVATE-CANARY' });
    expect(event).toMatchObject({ schemaVersion: 1, eventId, workflowId: runId, requestId: runId, attemptId: eventId, executionId: runId,
      featureId: 'cv-analyst', domainPromptVersion: 'business-cv-analyst-v1', modelPolicyVersion: 'business-agent-v1', inputTokens: 4, outputTokens: 8 });
    expect(JSON.stringify(event)).not.toContain('PRIVATE-CANARY');
    expect(event).not.toHaveProperty('knowledgeHashes');
    expect(event).not.toHaveProperty('actorId');
  });

  it('does not accept arbitrary version or numeric content in a valid-looking object', () => {
    const event = buildSafeExportEvent(context, { requestId: 'email@example.test', workflowId: 'private-path',
      model: 'email@example.test', inputTokens: 1e20, latencyMs: -1, errorCode: 'email@example.test', policyVersion: 'private-version' });
    expect(event).toMatchObject({ requestId: runId, workflowId: runId, modelPolicyVersion: 'business-agent-v1' });
    expect(event).not.toHaveProperty('inputTokens');
    expect(event).not.toHaveProperty('model');
  });

  it('samples the entire workflow consistently across events and environments', () => {
    expect(sampledWorkflow('test', runId, 0)).toBe(false);
    expect(sampledWorkflow('test', runId, 1)).toBe(true);
    expect(sampledWorkflow('test', runId, 0.4)).toBe(sampledWorkflow('test', runId.toUpperCase(), 0.4));
  });

  it('requires explicit environment mapping and preserves the production endpoint allowlist', () => {
    const base = { AGENT_LANGSMITH_ENABLED: 'true', LANGSMITH_API_KEY: 'fake-key', LANGSMITH_PROJECT: 'legacy-default' };
    expect(exportDestination(new ConfigService(base))).toBeNull();
    expect(exportDestination(new ConfigService({ ...base, LANGSMITH_ENVIRONMENT: 'prod', LANGSMITH_PROJECT_TEST: 'vintern-test' }))).toBeNull();
    expect(exportDestination(new ConfigService({ ...base, LANGSMITH_ENVIRONMENT: 'test', LANGSMITH_PROJECT_TEST: 'vintern-test', LANGSMITH_ENDPOINT: 'http://127.0.0.1:9123' }))).toBeNull();
    expect(exportDestination(new ConfigService({ ...base, LANGSMITH_ENVIRONMENT: 'test', LANGSMITH_PROJECT_TEST: 'vintern-test' }))).toMatchObject({ environment: 'test', project: 'vintern-test' });
  });
});
