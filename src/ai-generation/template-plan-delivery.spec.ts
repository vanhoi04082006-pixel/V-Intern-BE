import { deliveryPlanIssues } from './template-plan-delivery';
import type { PlannedTask, SprintPlan } from './sprint-plan.schema';

const blueprint = { deliveryMode: 'fullstack', sprints: [{ tasks: [
  { key: 'ui', role: 'frontend', title: 'Biểu mẫu' },
  { key: 'api', role: 'backend', title: 'API lưu dữ liệu' },
  { key: 'ban-giao', role: 'backend', title: 'Nghiệm thu', dependsOn: ['ui', 'api'] },
] }] };
const roster = [{ userId: 'student-1', roleInProject: 'frontend' }, { userId: 'student-2', roleInProject: 'backend' }];
const job = (key: string, assigneeId: string, suggestedRole: string, dependsOn: string[] = []): PlannedTask => ({
  key, title: key, assigneeId, suggestedRole, dependsOn, dueDate: '2026-12-30', description: 'Mô tả',
  priority: 'medium', storyPoints: 2, acceptanceCriteria: ['Chạy kịch bản'], expectedOutput: 'Kết quả có bằng chứng',
});
const plan = (tasks: PlannedTask[], milestone = true): SprintPlan => ({
  sprints: [{ code: null, name: 'Xây sản phẩm', goal: null, startDate: '2026-12-29', endDate: '2026-12-30', tasks }],
  milestones: milestone ? [{ key: 'm1', title: 'Bàn giao', dueDate: '2026-12-30', taskKeys: ['ban-giao'] }] : [],
});

it('keeps the FE, BE and integration tasks with the responsible role and delivery milestone', () => {
  expect(deliveryPlanIssues(blueprint, plan([
    job('ui', 'student-1', 'frontend'), job('api', 'student-2', 'backend'),
    job('ban-giao', 'student-2', 'backend', ['ui', 'api']),
  ]), roster)).toEqual([]);
});

it('rejects a draft that drops API work, loses an integration dependency, or assigns the wrong role', () => {
  const issues = deliveryPlanIssues(blueprint, plan([
    job('ui', 'student-2', 'backend'), job('ban-giao', 'student-2', 'backend', ['ui']),
  ], false), roster);
  expect(issues).toEqual([
    expect.stringContaining('frontend'), expect.stringContaining('API lưu dữ liệu'),
    expect.stringContaining('tiền đề'), expect.stringContaining('mốc nghiệm thu'),
  ]);
  expect(deliveryPlanIssues({ sprints: [] }, plan([]), roster)).toEqual([]);
});
