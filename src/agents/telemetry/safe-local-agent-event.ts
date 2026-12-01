import { knowledgeAssistant } from '../definitions/knowledge-assistant.definition';
import { BUSINESS_AGENTS } from '../definitions/business-agents';

/** Local diagnostics are metadata only. Content and arbitrary exception messages never enter this table. */
export function safeAgentEvent(input: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const key of ['steps', 'inputTokens', 'outputTokens', 'latencyMs', 'evidenceCount', 'estimatedMicrocredits']) {
    const value = input[key];
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) safe[key] = value;
  }
  if (typeof input.status === 'string' && ['queued', 'running', 'succeeded', 'failed', 'cancelled'].includes(input.status)) safe.status = input.status;
  if (typeof input.errorCode === 'string' && /^(AGENT|AI|KNOWLEDGE)_[A-Z_]{1,55}$/.test(input.errorCode)) safe.errorCode = input.errorCode;
  for (const key of ['model', 'requestedModel']) {
    const value = input[key];
    if (typeof value === 'string' && value.length <= 128 && /^(?:gemini-|gpt[-:])[a-z0-9.-]+(?::[a-z0-9.-]+)*$/.test(value)) safe[key] = value;
  }
  if (input.provider === 'shopaikey' || input.provider === 'shopaikey-gemini') safe.provider = input.provider;
  if (typeof input.fallbackUsed === 'boolean') safe.fallbackUsed = input.fallbackUsed;
  if (input.promptVersion === knowledgeAssistant.promptVersion || BUSINESS_AGENTS.some(agent => agent.promptVersion === input.promptVersion)) safe.promptVersion = input.promptVersion;
  if (typeof input.policyVersion === 'string' && ([knowledgeAssistant.policyVersion, 'business-agent-v1'].includes(input.policyVersion) || /^shopv1-[a-f0-9]{24}$/.test(input.policyVersion))) safe.policyVersion = input.policyVersion;
  if (Array.isArray(input.knowledgeHashes)) safe.knowledgeHashes = input.knowledgeHashes.filter((value): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)).slice(0, 15);
  return safe;
}
