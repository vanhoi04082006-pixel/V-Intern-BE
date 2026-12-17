import { ConflictException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DataSource } from 'typeorm';
import { cvPriorityCommand } from './cv-priority.policy';
import { recordCvProcessing } from './cv-processing-journal';
import {lockActiveAdmin} from '../rbac/active-admin';

export const cvCanPrioritize = `a.verifiedAt IS NOT NULL AND a.status='queued' AND r.status='open'
  AND NOT EXISTS(SELECT 1 FROM interview_bookings b WHERE b.applicationId=a.id AND b.status='confirmed')`;
/** Scheduling metadata only. A leased/new-revision CV must never be reprioritized by stale intent. */
export async function prioritizeCvProcessing(db: DataSource, actor: string, id: string, raw: unknown) {
  const input = cvPriorityCommand(raw);
  const requestHash = createHash('sha256').update(JSON.stringify([actor.toLowerCase(), id.toLowerCase(), 'priority', input.version, input.revision, input.priority])).digest('hex');
  return db.transaction(async em => {
    await lockActiveAdmin(em,actor,'applications.manage');
    const [prior] = await em.query('SELECT requestHash,resultJson FROM cv_monitor_commands WITH(UPDLOCK,HOLDLOCK) WHERE requestId=@0', [input.requestId]);
    if (prior) {
      if (prior.requestHash !== requestHash) throw new ConflictException('Command ID already used for a different CV intent.');
      return JSON.parse(prior.resultJson) as { id: string; status: string; revision: number; priority: number };
    }
    const [cv] = await em.query('SELECT revision,processingPriority,CONVERT(varchar(18),CONVERT(binary(8),monitorVersion),1) version FROM cv_applications WITH(UPDLOCK,HOLDLOCK) WHERE id=@0', [id]);
    if (!cv) throw new NotFoundException('CV application not found.');
    if (cv.revision !== input.revision || cv.version.toLowerCase() !== input.version) throw new ConflictException('CV revision or state changed; refresh before adjusting priority.');
    const changed = await em.query(`UPDATE a SET processingPriority=@1,updatedAt=SYSUTCDATETIME() OUTPUT inserted.id
      FROM cv_applications a JOIN recruitment_rounds r ON r.id=a.roundId WHERE a.id=@0 AND a.revision=@2 AND ${cvCanPrioritize}`, [id, input.priority, input.revision]);
    if (!changed.length) throw new ConflictException('Only verified queued CVs in an open round without a confirmed booking allow priority changes.');
    const result = { id, status: 'queued', revision: input.revision, priority: input.priority };
    await recordCvProcessing(em, id, 'admin_priority', undefined, actor);
    await em.query("INSERT INTO application_events(applicationId,kind,message) VALUES(@0,'admin_priority',N'Quản trị viên đã thay đổi độ ưu tiên xử lý CV.')", [id]);
    await em.query("INSERT INTO audit_logs(actorId,action,targetType,targetId,detail) VALUES(@0,'cv.processing.priority','cv_application',@1,@2)", [actor, id, JSON.stringify({ requestId: input.requestId, expectedVersion: input.version, revision: input.revision, previousPriority: cv.processingPriority, priority: input.priority })]);
    await em.query("INSERT INTO cv_monitor_commands(requestId,actorId,applicationId,action,requestHash,resultJson) VALUES(@0,@1,@2,'priority',@3,@4)", [input.requestId, actor, id, requestHash, JSON.stringify(result)]);
    return result;
  });
}
