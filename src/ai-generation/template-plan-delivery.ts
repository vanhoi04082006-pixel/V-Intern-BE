import type { SprintPlan } from './sprint-plan.schema';

/** The pinned blueprint and the validated plan are authoritative for guided templates. */
export function deliveryPlanIssues(
  definition: Record<string, unknown> | null,
  plan: SprintPlan,
  members: ReadonlyArray<{ userId: string; roleInProject: string | null }>,
): string[] {
  if (!definition?.deliveryMode) return [];
  const blueprint = definition.sprints as Array<{ tasks: Array<{ key: string; role: string; title: string; dependsOn?: string[] }> }>;
  const roster = new Map(members.map(member => [member.userId.toLowerCase(), member.roleInProject]));
  const tasks = new Map(plan.sprints.flatMap(sprint => sprint.tasks).map(task => [task.key, task]));
  const issues: string[] = [];
  for (const task of blueprint.flatMap(sprint => sprint.tasks)) {
    const planned = tasks.get(task.key);
    if (!planned) {
      issues.push(`Kế hoạch thiếu việc “${task.title}” (${task.key}).`);
      continue;
    }
    if (!planned.expectedOutput?.trim() || !planned.acceptanceCriteria.length) issues.push(`Việc “${planned.title}” cần đầu ra và tiêu chí kiểm tra.`);
    if (planned.suggestedRole !== task.role || roster.get(planned.assigneeId?.toLowerCase() ?? '') !== task.role) {
      issues.push(`Việc “${planned.title}” phải được giao cho thành viên có vai trò ${task.role}.`);
    }
    const dependencies = new Set(planned.dependsOn);
    if (task.dependsOn?.some(key => !dependencies.has(key))) issues.push(`Việc “${planned.title}” thiếu việc tiền đề từ mẫu dự án.`);
  }
  if (!plan.milestones?.some(milestone => milestone.taskKeys.includes('ban-giao'))) issues.push('Kế hoạch chưa có mốc nghiệm thu bản bàn giao.');
  return issues;
}
