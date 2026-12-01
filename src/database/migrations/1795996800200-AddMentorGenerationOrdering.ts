import { MigrationInterface, QueryRunner } from 'typeorm';

/** Expand-only deployment. Historical chat rows retain their legacy ordering. */
export class AddMentorGenerationOrdering1795996800200 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE ai_mentor_conversations ADD
      nextMessageSeq int NOT NULL CONSTRAINT DF_mentor_next_seq DEFAULT 1,
      generation int NOT NULL CONSTRAINT DF_mentor_generation DEFAULT 0,
      activeGenerationMessageId uniqueidentifier NULL,
      generationLeaseOwner uniqueidentifier NULL,
      generationLeaseUntil datetime2 NULL`);
    await q.query(`ALTER TABLE ai_mentor_messages ADD
      messageSeq int NULL, replyToMessageId uniqueidentifier NULL,
      requestId nvarchar(128) COLLATE Latin1_General_100_BIN2 NULL,
      requestHash nvarchar(64) NULL, generationState nvarchar(16) NULL,
      generation int NULL, generationDeadline datetime2 NULL,
      generationErrorCode nvarchar(64) NULL, responseMetadataJson nvarchar(max) NULL`);
    await q.query(`ALTER TABLE ai_mentor_messages ADD CONSTRAINT CK_mentor_generation_state
      CHECK (generationState IS NULL OR generationState IN ('queued','generating','succeeded','failed','unknown','cancelled'))`);
    await q.query(`CREATE UNIQUE INDEX UX_mentor_message_seq ON ai_mentor_messages(conversationId,messageSeq) WHERE messageSeq IS NOT NULL`);
    await q.query(`CREATE UNIQUE INDEX UX_mentor_request_id ON ai_mentor_messages(conversationId,requestId) WHERE requestId IS NOT NULL`);
    await q.query(`CREATE UNIQUE INDEX UX_mentor_reply_to ON ai_mentor_messages(conversationId,replyToMessageId) WHERE replyToMessageId IS NOT NULL`);
    await q.query(`CREATE INDEX IX_mentor_generation_queue ON ai_mentor_messages(conversationId,generationState,messageSeq)`);
  }

  // Automatic rollback must not discard message identities or provenance.
  // Roll back the application/flag; retain the compatible expanded schema.
  async down(_q: QueryRunner): Promise<void> {
    throw new Error('Mentor ordering schema contains durable identities; disable AI_MENTOR_ORDERING_ENABLED to roll back safely.');
  }
}
