import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export type MentorGenerationState = 'queued' | 'generating' | 'succeeded' | 'failed' | 'unknown' | 'cancelled';

/**
 * AiMentorMessage (Phase 6, spec 10/53) — one bounded chat row.
 * Only 'user' and 'assistant' roles are persisted: the hidden system
 * prompt and the authorized context payload are NEVER stored as chat
 * messages (spec 10). `aiRunId` links an assistant row to its AIRun
 * provenance (plain column, no FK — provenance survives retention).
 */
@Entity({ name: 'ai_mentor_messages' })
@Index('IX_ai_mentor_messages_conversation_createdAt', ['conversationId', 'createdAt'])
@Index('IX_ai_mentor_messages_aiRunId', ['aiRunId'])
export class AiMentorMessage {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column('uuid', { name: 'conversationId' })
  conversationId!: string;

  /** 'user' | 'assistant' — DB CHECK bounded (spec 10). */
  @Column({ type: 'nvarchar', length: 16, name: 'role' })
  role!: 'user' | 'assistant';

  /** Bounded at the service layer (1..8000 chars user, ≤ 8000 assistant). */
  @Column({ type: 'nvarchar', name: 'content' })
  content!: string;

  /** AIRun provenance for assistant rows (null for user rows). */
  @Column('uuid', { name: 'aiRunId', nullable: true })
  aiRunId!: string | null;

  @CreateDateColumn({ type: 'datetime2', name: 'createdAt' })
  createdAt!: Date;
}

/** Only the opted-in ordering coordinator uses the expanded metadata. */
@Entity({ name: 'ai_mentor_messages' })
export class AiMentorOrderedMessage extends AiMentorMessage {
  @Column('int', { nullable: true })
  messageSeq!: number | null;

  @Column('uuid', { nullable: true })
  replyToMessageId!: string | null;

  @Column('nvarchar', { length: 128, nullable: true })
  requestId!: string | null;

  @Column('nvarchar', { length: 64, nullable: true })
  requestHash!: string | null;

  @Column('nvarchar', { length: 16, nullable: true })
  generationState!: MentorGenerationState | null;

  @Column('int', { nullable: true })
  generation!: number | null;

  @Column('datetime2', { nullable: true })
  generationDeadline!: Date | null;

  @Column('nvarchar', { length: 64, nullable: true })
  generationErrorCode!: string | null;

  @Column('nvarchar', { nullable: true })
  responseMetadataJson!: string | null;
}
