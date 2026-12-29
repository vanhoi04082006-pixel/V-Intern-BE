import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AuditLog } from './entities/audit-log.entity';
import { User } from '../users/entities/user.entity';

export interface RecordAuditInput {
  actorId?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  detail?: unknown;
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * Append-only audit writer. Never redacts callers: failures are logged
 * server-side and swallowed so a broken audit sink cannot break business
 * operations (availability trumps audit completeness here; the error log
 * is the reconciliation source).
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(@InjectRepository(AuditLog) private readonly repo: Repository<AuditLog>) {}

  async record(input: RecordAuditInput): Promise<void> {
    try {
      await this.repo.insert({
        actorId: input.actorId ?? null,
        action: input.action,
        targetType: input.targetType ?? null,
        targetId: input.targetId ?? null,
        detail: input.detail === undefined ? null : JSON.stringify(input.detail),
        ip: input.ip ?? null,
        userAgent: input.userAgent ?? null,
      });
    } catch {
      this.logger.error(`audit insert failed for action=${input.action}`);
    }
  }

  async list(filters: {
    page: number;
    pageSize: number;
    actorId?: string;
    action?: string;
    search?: string;
    from?: Date;
    to?: Date;
  }): Promise<{ items: (AuditLog & { actorName: string | null })[]; total: number }> {
    const qb = this.repo.createQueryBuilder('a');
    if (filters.actorId) qb.andWhere('a.actorId = :actorId', { actorId: filters.actorId });
    if (filters.action) qb.andWhere('a.action = :action', { action: filters.action });
    if (filters.search?.trim()) qb.andWhere(`(CHARINDEX(:search,a.action COLLATE Vietnamese_100_CI_AI)>0
      OR CHARINDEX(:search,CONVERT(nvarchar(128),a.targetId))>0
      OR CHARINDEX(:search,CONVERT(nvarchar(36),a.actorId))>0
      OR EXISTS(SELECT 1 FROM users auditActor WHERE auditActor.id=a.actorId
        AND CHARINDEX(:search,auditActor.displayName COLLATE Vietnamese_100_CI_AI)>0))`, { search: filters.search.trim() });
    if (filters.from) qb.andWhere('a.createdAt >= :from', { from: filters.from });
    if (filters.to) qb.andWhere('a.createdAt <= :to', { to: filters.to });
    qb.orderBy('a.createdAt', 'DESC').addOrderBy('a.id', 'DESC')
      .skip((filters.page - 1) * filters.pageSize)
      .take(filters.pageSize);
    const [items, total] = await qb.getManyAndCount();
    const actorIds = [...new Set(items.flatMap(row => row.actorId ? [row.actorId] : []))];
    const actors = actorIds.length ? await this.repo.manager.getRepository(User).find({
      where: { id: In(actorIds) }, select: { id: true, displayName: true },
    }) : [];
    const names = new Map(actors.map(actor => [actor.id.toLowerCase(), actor.displayName]));
    return { items: items.map(item => ({ ...item, actorName: names.get(item.actorId?.toLowerCase() ?? '') ?? null })), total };
  }
}
