import { EntityManager } from 'typeorm';
import { createHash } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import type { DataClass } from './data-lifecycle';
import type { GovernanceCounts } from './governance-contracts';

/** Closed SQL allowlist. A policy or request can never supply a table, predicate or column. */
export const locallyRedactable = new Set<DataClass>(['mentor_conversations', 'agent_checkpoints', 'tool_receipts', 'ai_outputs', 'telemetry']);
const terminal = "a.status IN('succeeded','failed','cancelled') AND a.leaseOwner IS NULL";

export async function governedCounts(em: EntityManager, subjectId: string, dataClass: DataClass): Promise<GovernanceCounts> {
  // HOLDLOCK protects the selected owner range; writers must additionally be quiesced for execution.
  if (dataClass === 'mentor_conversations') {
    await em.query('SELECT id FROM ai_mentor_conversations WITH(UPDLOCK,HOLDLOCK) WHERE userId=@0', [subjectId]);
    const [counts]: GovernanceCounts[] = await em.query(`SELECT
      (SELECT COUNT(*) FROM ai_mentor_conversations WHERE userId=@0 AND status<>'archived') +
      (SELECT COUNT(*) FROM ai_mentor_messages m JOIN ai_mentor_conversations c ON c.id=m.conversationId WHERE c.userId=@0 AND m.generationState IN('queued','generating')) +
      (SELECT COUNT(*) FROM ai_runs WHERE userId=@0 AND status='running') +
      (SELECT COUNT(*) FROM ai_executions WHERE actorId=@0 AND status IN('active','validated') AND cancelRequestedAt IS NULL AND deadlineAt>SYSUTCDATETIME()) AS activeCount,
      (SELECT COUNT(*) FROM ai_mentor_messages m JOIN ai_mentor_conversations c ON c.id=m.conversationId WHERE c.userId=@0) +
      (SELECT COUNT(*) FROM ai_mentor_conversations WHERE userId=@0) AS affectedCount,0 AS exportedCount`, [subjectId]);
    return counts;
  }
  await em.query('SELECT id FROM agent_runs WITH(UPDLOCK,HOLDLOCK) WHERE actorId=@0', [subjectId]);
  const active = `(SELECT COUNT(*) FROM agent_runs a WHERE a.actorId=@0 AND NOT(${terminal})) + (SELECT COUNT(*) FROM ai_executions WHERE actorId=@0 AND status IN('active','validated') AND cancelRequestedAt IS NULL AND deadlineAt>SYSUTCDATETIME())`;
  let affected: string;
  let exported = '0';
  switch (dataClass) {
    case 'agent_checkpoints':
      affected = '(SELECT COUNT(*) FROM agent_checkpoints c JOIN agent_runs a ON a.id=c.runId WHERE a.actorId=@0) + (SELECT COUNT(*) FROM agent_checkpoint_writes c JOIN agent_runs a ON a.id=c.runId WHERE a.actorId=@0) + (SELECT COUNT(*) FROM agent_runs a WHERE a.actorId=@0)'; break;
    case 'tool_receipts':
      affected = '(SELECT COUNT(*) FROM agent_tool_receipts c JOIN agent_runs a ON a.id=c.runId WHERE a.actorId=@0) + (SELECT COUNT(*) FROM agent_runs a WHERE a.actorId=@0)'; break;
    case 'ai_outputs':
      affected = '(SELECT COUNT(*) FROM agent_runs a WHERE a.actorId=@0)'; break;
    case 'telemetry':
      affected = '(SELECT COUNT(*) FROM agent_events c JOIN agent_runs a ON a.id=c.runId WHERE a.actorId=@0)';
      exported = "(SELECT COUNT(*) FROM agent_events c JOIN agent_runs a ON a.id=c.runId WHERE a.actorId=@0 AND c.exportSentAt IS NOT NULL)"; break;
    default: throw new ConflictException('This store requires a separately authorized domain or external workflow.');
  }
  const [counts]: GovernanceCounts[] = await em.query(`SELECT ${active} AS activeCount,${affected} AS affectedCount,${exported} AS exportedCount`, [subjectId]);
  return counts;
}

export async function redactGovernedStore(em: EntityManager, subjectId: string, dataClass: DataClass): Promise<void> {
  const marker = JSON.stringify({ redacted: true });
  switch (dataClass) {
    case 'mentor_conversations':
      await em.query("UPDATE ai_mentor_messages SET content=N'[redacted]',responseMetadataJson=NULL,requestHash=NULL FROM ai_mentor_messages m JOIN ai_mentor_conversations c ON c.id=m.conversationId WHERE c.userId=@0 AND c.status='archived'", [subjectId]);
      await em.query("UPDATE ai_mentor_conversations SET title=NULL,generation=generation+1,activeGenerationMessageId=NULL,generationLeaseOwner=NULL,generationLeaseUntil=NULL WHERE userId=@0 AND status='archived'", [subjectId]);
      return;
    case 'agent_checkpoints':
      // Preserve the fenced runtime row and accounting; erase only reconstructable private state.
      await em.query('DELETE c FROM agent_checkpoint_writes c JOIN agent_runs a ON a.id=c.runId WHERE a.actorId=@0', [subjectId]);
      await em.query('DELETE c FROM agent_checkpoints c JOIN agent_runs a ON a.id=c.runId WHERE a.actorId=@0', [subjectId]);
      await em.query("UPDATE agent_runs SET inputJson=N'{}',status='cancelled',retryable=0,errorCode='AI_DATA_REDACTED',updatedAt=SYSUTCDATETIME() WHERE actorId=@0", [subjectId]);
      return;
    case 'tool_receipts':
      await em.query('UPDATE agent_tool_receipts SET resultJson=@1,resultHash=@2 FROM agent_tool_receipts c JOIN agent_runs a ON a.id=c.runId WHERE a.actorId=@0', [subjectId, marker, createHash('sha256').update(marker).digest('hex')]);
      break;
    case 'ai_outputs':
      await em.query('UPDATE agent_runs SET outputJson=NULL WHERE actorId=@0', [subjectId]);
      break;
    case 'telemetry':
      await em.query("UPDATE agent_events SET metadataJson=N'{}',exportPayload=NULL,exportStatus='redacted',exportGeneration=exportGeneration+1,exportOwner=NULL,exportLeaseUntil=NULL,exportErrorCode='DATA_REDACTED' FROM agent_events c JOIN agent_runs a ON a.id=c.runId WHERE a.actorId=@0", [subjectId]);
      return;
    default: throw new ConflictException('This store has no automatic redaction adapter.');
  }
  await em.query("UPDATE agent_runs SET status='cancelled',retryable=0,errorCode='AI_DATA_REDACTED',updatedAt=SYSUTCDATETIME() WHERE actorId=@0", [subjectId]);
}
