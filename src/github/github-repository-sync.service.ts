import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { GithubRepositoriesService } from './github-repositories.service';
import { DomainWorkers } from '../operations/domain-workers.service';

/** Bounded round-robin batches also pick up members who connect after Start. */
@Injectable()
export class GithubRepositorySyncService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GithubRepositorySyncService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private stopping = false;
  private after = '00000000-0000-0000-0000-000000000000';
  constructor(private readonly db: DataSource, private readonly repos: GithubRepositoriesService, private readonly config: ConfigService,
    private readonly workers: DomainWorkers = new DomainWorkers(db, config)) {
    this.workers.register('repository_sync', this.config.get('NODE_ENV') !== 'test' && this.config.get('GITHUB_REPOSITORY_SYNC_ENABLED', 'true') === 'true', 1);
  }
  onModuleInit() {
    if (this.config.get('NODE_ENV') === 'test' || this.config.get('GITHUB_REPOSITORY_SYNC_ENABLED', 'true') !== 'true') return;
    this.timer = setInterval(() => void this.tick(), 60000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    this.stopping = true;
    this.workers.observe('repository_sync', this.running ? 1 : 0, true);
    if (this.timer) clearInterval(this.timer);
    const deadline = Date.now() + 25000;
    while (this.running && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  }
  async tick() {
    if (this.running || this.stopping) return;
    this.running = true;
    this.workers.observe('repository_sync', 1, false, true);
    try {
      if (!await this.workers.canPoll('repository_sync')) return;
      const sessions: Array<{ id: string; leadInstructorId: string }> = await this.db.query(`SELECT TOP(3) se.id,se.leadInstructorId FROM internship_sessions se
        JOIN users lead ON lead.id=se.leadInstructorId AND lead.status='active'
        LEFT JOIN session_repositories r ON r.sessionId=se.id
        WHERE se.status='active' AND se.leadInstructorId IS NOT NULL
        AND (r.status='ready' OR EXISTS(SELECT 1 FROM github_repository_account WHERE id=1))
        ORDER BY CASE WHEN se.id>CAST(@0 AS uniqueidentifier) THEN 0 ELSE 1 END,se.id`, [this.after]);
      for (const session of sessions) {
        if (this.stopping) break;
        // Release the control transaction before GitHub I/O; admitted work drains.
        if (!await this.db.transaction(em => this.workers.beforeClaim(em, 'repository_sync'))) break;
        this.after = session.id;
        try { await this.repos.provision(session.id, session.leadInstructorId); }
        catch { this.logger.warn(`Repository sync requires configuration or retry for session ${session.id}.`); }
      }
    } catch { this.logger.warn('Repository sync is temporarily unavailable.'); }
    finally { this.running = false; this.workers.observe('repository_sync', 0, this.stopping); }
  }
}
