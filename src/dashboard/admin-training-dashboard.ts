import { BadRequestException } from '@nestjs/common';
import type { DataSource } from 'typeorm';

const studentActivityActions = `('auth.login','task.status_changed','task.progress_updated','submission.create',
  'interview.meeting.answer_confirmed','interview.submitted')`;

// A V-Intern internship_session is a cohort. An assignment is one student's internship in it.
const scope = `
  ;WITH accounts AS (
    SELECT u.id,u.displayName,u.email,u.username,u.status FROM users u WHERE u.status<>'deleted'
  ), roleLinks AS (
    SELECT userId,roleId FROM user_roles UNION
    SELECT gm.userId,gr.roleId FROM group_members gm JOIN group_roles gr ON gr.groupId=gm.groupId
  ), scopedAssignments AS (
    SELECT a.id,a.internId,a.sessionId,a.projectId,a.assignedAt,a.completedAt,s.name cohort,s.status cohortStatus,
      CASE WHEN a.status='completed' THEN 'completed'
        WHEN s.status IN ('draft','upcoming') THEN 'preparing' ELSE 'active' END stage,
      ROW_NUMBER() OVER(PARTITION BY a.internId ORDER BY a.assignedAt DESC,a.id DESC) latest
    FROM assignments a JOIN internship_sessions s ON s.id=a.sessionId
    JOIN accounts u ON u.id=a.internId
    WHERE a.status IN ('active','completed') AND s.status<>'cancelled' AND (@0 IS NULL OR s.id=@0)
  ), students AS (
    SELECT u.id,u.displayName,u.username,u.email,a.cohort,a.assignedAt,
      CAST(100.0*taskProgress.done/NULLIF(taskProgress.total,0) AS decimal(5,1)) progress,
      COALESCE(a.stage,'preparing') stage,p.orientationPending
    FROM accounts u
    LEFT JOIN recruitment_profiles p ON p.userId=u.id AND p.status='passed'
    LEFT JOIN scopedAssignments a ON a.internId=u.id AND a.latest=1
    OUTER APPLY (
      SELECT COUNT(*) total,SUM(CASE WHEN t.status='done' THEN 1 ELSE 0 END) done
      FROM tasks t JOIN sprints sp ON sp.id=t.sprintId
      WHERE t.assigneeId=u.id AND t.projectId=a.projectId AND sp.sessionId=a.sessionId AND t.deletedAt IS NULL
    ) taskProgress
    WHERE (a.id IS NOT NULL OR @0 IS NULL)
      AND EXISTS (SELECT 1 FROM roleLinks links JOIN roles r ON r.id=links.roleId
        WHERE links.userId=u.id AND r.code='intern')
  ), issued AS (
    SELECT c.id,c.certificateNumber,COALESCE(policy.name,c.policyCode) AS certificateType,
      COALESCE(c.holderNameSnapshot,u.displayName) displayName,
      COALESCE(c.sessionNameSnapshot,s.name) cohort,c.issuedAt
    FROM certificates c LEFT JOIN accounts u ON u.id=c.userId
    LEFT JOIN internship_sessions s ON s.id=c.sessionId
    LEFT JOIN certificate_policies policy ON policy.code=c.policyCode AND policy.version=c.policyVersion
    WHERE c.status='issued' AND (@0 IS NULL OR c.sessionId=@0)
  ), outcomes AS (
    SELECT a.id,a.internId,a.cohort,a.assignedAt,a.stage,
      CASE WHEN a.stage<>'completed' THEN NULL
        WHEN EXISTS (SELECT 1 FROM certificates c WHERE c.assignmentId=a.id AND c.status='issued') THEN 'passed'
        WHEN e.overallScore IS NULL OR k.finalScore IS NULL OR policy.id IS NULL THEN 'pending'
        WHEN (policy.requireRecruitmentPassed=1 AND COALESCE(p.status,'')<>'passed')
          OR e.overallScore<policy.minEvaluationScore OR k.finalScore<policy.minKpiScore THEN 'failed'
        ELSE 'passed' END outcome
    FROM scopedAssignments a LEFT JOIN recruitment_profiles p ON p.userId=a.internId
    OUTER APPLY (SELECT TOP(1) e.overallScore FROM evaluations e
      WHERE e.internId=a.internId AND e.sessionId=a.sessionId AND e.status='finalized'
      ORDER BY e.finalizedAt DESC,e.id DESC) e
    OUTER APPLY (SELECT TOP(1) r.finalScore FROM kpi_results r JOIN kpi_periods period ON period.id=r.periodId
      WHERE r.userId=a.internId AND r.status='calculated' AND period.status IN ('finalized','closed')
        AND period.endDate>a.assignedAt AND period.startDate<=a.completedAt
      ORDER BY r.calculatedAt DESC,r.id DESC) k
    OUTER APPLY (SELECT TOP(1) id,minEvaluationScore,minKpiScore,requireRecruitmentPassed
      FROM certificate_policies WHERE code='V-INTERN-COMPLETE' AND isActive=1 ORDER BY version DESC) policy
  ), recentActivity AS (
    SELECT a.actorId,a.createdAt FROM audit_logs a
    WHERE a.action IN ${studentActivityActions}
      AND a.actorId IS NOT NULL AND a.createdAt>=DATEADD(day,-@1, SYSUTCDATETIME())
  ), attention AS (
    SELECT st.id,st.displayName,st.cohort,activity.lastActivity,
      CASE WHEN st.orientationPending=1 THEN N'Chưa đạt trắc nghiệm nội quy' ELSE N'Lâu chưa hoạt động' END reason
    FROM students st OUTER APPLY (
      SELECT TOP(1) a.createdAt lastActivity FROM audit_logs a
      WHERE a.actorId=st.id AND a.action IN ${studentActivityActions}
      ORDER BY a.createdAt DESC
    ) activity
    WHERE st.orientationPending=1 OR (st.stage='active'
      AND COALESCE(activity.lastActivity,st.assignedAt)<DATEADD(day,-@2,SYSUTCDATETIME()))
  )`;

const groups = {
  accounts: `SELECT u.id,u.displayName,u.email,u.status,
    (SELECT STRING_AGG(r.name,', ') FROM roleLinks links JOIN roles r ON r.id=links.roleId WHERE links.userId=u.id) roles
    FROM accounts u WHERE (@3 IS NULL OR EXISTS (
      SELECT 1 FROM roleLinks links JOIN roles r ON r.id=links.roleId WHERE links.userId=u.id AND r.code=@3))`,
  students: `SELECT id,displayName,username,cohort,stage,progress FROM students WHERE @3 IS NULL OR stage=@3`,
  internships: `SELECT a.id,u.displayName,a.cohort,a.assignedAt,a.stage,a.outcome
    FROM outcomes a JOIN accounts u ON u.id=a.internId WHERE @3 IS NULL OR a.stage=@3 OR a.outcome=@3`,
  certificates: `SELECT id,displayName,cohort,certificateType,certificateNumber,issuedAt FROM issued`,
  cohorts: `SELECT id,name displayName,startDate,endDate,status FROM internship_sessions
    WHERE status<>'cancelled' AND (@0 IS NULL OR id=@0) AND (@3 IS NULL OR status=@3)`,
  questions: `SELECT id,prompt displayName,roleCode,category,difficulty FROM interview_questions`,
  projects: `SELECT id,name displayName,code,status FROM projects WHERE status='active'`,
  templates: `SELECT id,name displayName,code,status FROM project_templates`,
  recruitment: `SELECT id,name displayName,status,opensAt,closesAt FROM recruitment_rounds
    WHERE status='open' AND opensAt<=SYSUTCDATETIME() AND closesAt>SYSUTCDATETIME()`,
  cv: `SELECT a.id,a.fullName displayName,r.name cohort,a.status,a.createdAt submittedAt
    FROM cv_applications a JOIN recruitment_rounds r ON r.id=a.roundId`,
  attention: `SELECT id,displayName,cohort,reason,lastActivity FROM attention`,
  activity: `SELECT st.id,st.displayName,st.username,st.cohort FROM students st
    WHERE EXISTS(SELECT 1 FROM recentActivity a WHERE a.actorId=st.id AND
      CONVERT(date,DATEADD(hour,7,a.createdAt))=TRY_CONVERT(date,@3,23))`,
} as const;
type Group = keyof typeof groups;

const validGroup = (group: string): group is Group => Object.prototype.hasOwnProperty.call(groups, group);
const activityDays = 14;
const roles = ['intern','instructor','admin'];
const stages = ['preparing','active','completed'];

function localDay(date: Date): string {
  return new Date(date.getTime()+7*3_600_000).toISOString().slice(0,10);
}

export async function adminTrainingSummary(db: DataSource, cohortId: string | undefined, inactiveDays: number) {
  const args = [cohortId ?? null, activityDays+1, inactiveDays];
  const [counts, cohorts, accountRoles, activity] = await Promise.all([
    db.query(scope+`
      SELECT (SELECT COUNT(*) FROM accounts) accounts,
        (SELECT COUNT(*) FROM students WHERE stage='preparing') studentPreparing,
        (SELECT COUNT(*) FROM students WHERE stage='active') studentActive,
        (SELECT COUNT(*) FROM students WHERE stage='completed') studentCompleted,
        (SELECT COUNT(*) FROM scopedAssignments WHERE stage='preparing') internshipPreparing,
        (SELECT COUNT(*) FROM scopedAssignments WHERE stage='active') internshipActive,
        (SELECT COUNT(*) FROM scopedAssignments WHERE stage='completed') internshipCompleted,
        (SELECT COUNT(*) FROM outcomes WHERE outcome='passed') internshipPassed,
        (SELECT COUNT(*) FROM outcomes WHERE outcome='failed') internshipFailed,
        (SELECT COUNT(*) FROM outcomes WHERE outcome='pending') internshipPending,
        (SELECT COUNT(*) FROM issued) certificates,(SELECT COUNT(*) FROM attention) attention`, args),
    db.query("SELECT id,name FROM internship_sessions WHERE status<>'cancelled' ORDER BY startDate DESC,id"),
    db.query(`SELECT r.code,COUNT(*) total FROM (
        SELECT userId,roleId FROM user_roles UNION
        SELECT gm.userId, gr.roleId FROM group_members gm JOIN group_roles gr ON gr.groupId=gm.groupId
      ) links JOIN roles r ON r.id=links.roleId JOIN users u ON u.id=links.userId AND u.status<>'deleted' GROUP BY r.code`),
    db.query(scope+`
      SELECT CONVERT(char(10),DATEADD(hour,7,a.createdAt),23) day,COUNT(DISTINCT a.actorId) total
      FROM recentActivity a JOIN students st ON st.id=a.actorId
      GROUP BY CONVERT(char(10),DATEADD(hour,7,a.createdAt),23)`,args),
  ]);
  const now = Date.now();
  const days = Array.from({ length: activityDays }, (_, i) => {
    const day = localDay(new Date(now - (activityDays - i - 1)*86_400_000));
    return { day, total: Number(activity.find((x: {day:string}) => x.day===day)?.total ?? 0) };
  });
  return { counts: counts[0], cohorts, accountRoles, activity:days, inactiveDays };
}

export async function adminTrainingDetails(db: DataSource, group: string, filter: string | undefined,
  cohortId: string | undefined, inactiveDays: number, query: string | undefined, page: number) {
  if (!validGroup(group)) throw new BadRequestException('Chỉ số tổng quan không hợp lệ.');
  const filterValid = group==='activity' ? !!filter && /^\d{4}-\d{2}-\d{2}$/.test(filter)
    : !filter || (group==='accounts' && roles.includes(filter))
      || (group==='cohorts' && filter==='active')
      || ((group==='students' || group==='internships') && stages.includes(filter))
      || (group==='internships' && ['passed','failed','pending'].includes(filter));
  if (!filterValid) throw new BadRequestException('Bộ lọc tổng quan không hợp lệ.');
  const pageSize = 20;
  const args = [cohortId ?? null, activityDays+1, inactiveDays, filter ?? null,
    query?.trim() ?? '', (page-1)*pageSize, pageSize];
  const searchable = group==='accounts' ? " OR CHARINDEX(@4,email)>0"
    : group==='students' || group==='activity' ? ' OR CHARINDEX(@4,username)>0' : '';
  const filtered = scope+`, details AS (${groups[group]}),
    matched AS (SELECT * FROM details WHERE @4='' OR CHARINDEX(@4,COALESCE(displayName,'') COLLATE Vietnamese_100_CI_AI)>0 ${searchable})`;
  const [count, items] = await Promise.all([
    db.query(filtered+' SELECT COUNT(*) total FROM matched',args.slice(0,5)),
    db.query(filtered+' SELECT * FROM matched ORDER BY displayName,id OFFSET @5 ROWS FETCH NEXT @6 ROWS ONLY',args),
  ]);
  return { items, total:Number(count[0]?.total ?? 0), page, pageSize };
}
