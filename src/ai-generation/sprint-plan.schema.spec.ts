import { validateSprintPlan } from './sprint-plan.schema';

const sprint = (overrides: Record<string, unknown> = {}) => ({
  name: 'Sprint 1',
  goal: 'Onboard and scaffold',
  startDate: '2026-11-01T00:00:00.000Z',
  endDate: '2026-11-14T00:00:00.000Z',
  tasks: [
    {
      title: 'Setup repo',
      description: 'Init monorepo',
      priority: 'high',
      storyPoints: 3,
      dueDate: '2026-11-05T00:00:00.000Z',
      suggestedRole: 'backend',
    },
  ],
  ...overrides,
});

describe('validateSprintPlan', () => {
  it('requires the explicitly requested sprint count before the draft can be shown', () => {
    const raw = { sprints: [sprint(), sprint({ name: 'Extra sprint', startDate: '2026-11-15', endDate: '2026-11-30', tasks: [] })] };
    expect(() => validateSprintPlan(raw, 1)).toThrow(expect.objectContaining({ reason: 'SPRINT_PLAN_COUNT_MISMATCH' }));
    expect(validateSprintPlan({ sprints: [sprint()] }, 1).sprints).toHaveLength(1);
    expect(validateSprintPlan(raw).sprints).toHaveLength(2);
  });
  it('preserves task outputs, estimates, skills, subtasks and milestone dependencies', () => {
    const plan = validateSprintPlan({ milestones: [{ key: 'm1', title: 'Ready for demo', dueDate: '2026-11-10', taskKeys: ['api', 'ui'] }], sprints: [sprint({ startDate: '2026-11-01', endDate: '2026-11-14', tasks: [
      { key: 'api', title: 'API', dueDate: '2026-11-04', expectedOutput: 'Validated endpoint', estimatedHours: 4, skillTags: ['REST'], complexity: 'beginner' },
      { key: 'ui', title: 'UI', parentKey: 'api', dueDate: '2026-11-08', dependsOn: ['api'] },
    ] })] });
    expect(plan.sprints[0].tasks[1]).toMatchObject({ key: 'ui', parentKey: 'api', dependsOn: ['api'] });
    expect(plan.milestones?.[0].taskKeys).toEqual(['api', 'ui']);
  });
  it.each([
    [{ key: 'a', title: 'A', dependsOn: ['unknown'] }],
    [{ key: 'a', title: 'A', dependsOn: ['b'] }, { key: 'b', title: 'B', dependsOn: ['a'] }],
    [{ key: 'a', title: 'A' }, { key: 'a', title: 'Duplicate' }],
    [{ key: 'a', title: 'A', parentKey: 'a' }],
  ])('rejects invalid or cyclic task references', (...tasks) => {
    expect(() => validateSprintPlan({ sprints: [sprint({ tasks })] })).toThrow();
  });
  it('retains bounded acceptance criteria and rejects malformed criteria', () => {
    const plan = validateSprintPlan({ sprints: [sprint({ tasks: [{ title: 'Task', acceptanceCriteria: [' Tests pass '] }] })] });
    expect(plan.sprints[0].tasks[0]).toMatchObject({ acceptanceCriteria: ['Tests pass'] });
    expect(() => validateSprintPlan({ sprints: [sprint({ tasks: [{ title: 'Task', acceptanceCriteria: [42] }] })] })).toThrow(/criteria/i);
  });
  it('retains each task guide independently of the project and other tasks', () => {
    const plan = validateSprintPlan({ sprints: [sprint({ tasks: [
      { key: 'api', title: 'API', documentation: '  1. Tạo GET /tasks.\n2. Kiểm tra 401 khi thiếu token.  ' },
      { key: 'ui', title: 'UI', documentation: '1. Hiển thị danh sách từ API.\n2. Kiểm tra trạng thái rỗng.' },
    ] })] });
    expect(plan.sprints[0].tasks[0]).toMatchObject({
      documentation: '1. Tạo GET /tasks.\n2. Kiểm tra 401 khi thiếu token.',
    });
    expect(plan.sprints[0].tasks[1]).toMatchObject({
      documentation: '1. Hiển thị danh sách từ API.\n2. Kiểm tra trạng thái rỗng.',
    });
  });
  it('accepts a task guide up to 12000 characters without truncating it', () => {
    const documentation = 'a'.repeat(12000);
    const plan = validateSprintPlan({ sprints: [sprint({ tasks: [{ title: 'Task', documentation }] })] });
    expect(plan.sprints[0].tasks[0]).toHaveProperty('documentation');
    expect((plan.sprints[0].tasks[0] as unknown as Record<string, unknown>).documentation).toHaveLength(12000);
  });
  it('rejects an oversized task guide before publication', () => {
    expect(() => validateSprintPlan({ sprints: [sprint({ tasks: [{ title: 'Task', documentation: 'a'.repeat(12001) }] })] }))
      .toThrow(/documentation.*12000/i);
  });
  it.each([42, ['Run tests'], { steps: ['Run tests'] }].map(documentation => ({ documentation })))('rejects a non-text task guide ($documentation)', ({ documentation }) => {
    expect(() => validateSprintPlan({ sprints: [sprint({ tasks: [{ title: 'Task', documentation }] })] }))
      .toThrow(/documentation.*string/i);
  });
  it('still accepts legacy task drafts without their own guide', () => {
    const plan = validateSprintPlan({ sprints: [sprint()] });
    expect(plan.sprints[0].tasks[0]).toMatchObject({ title: 'Setup repo', description: 'Init monorepo' });
  });
  it('accepts a well-formed plan and normalizes it', () => {
    const plan = validateSprintPlan({ sprints: [sprint(), sprint({ name: 'Sprint 2' })] });
    expect(plan.sprints).toHaveLength(2);
    expect(plan.sprints[0].tasks[0]).toMatchObject({ title: 'Setup repo', priority: 'high', storyPoints: 3 });
  });
  it('rejects empty plans and oversized ones', () => {
    expect(() => validateSprintPlan({ sprints: [] })).toThrow(/sprint/i);
    expect(() => validateSprintPlan({ sprints: Array.from({ length: 9 }, () => sprint()) })).toThrow(/sprint/i);
  });
  it('rejects bad dates, priorities and story points', () => {
    expect(() => validateSprintPlan({ sprints: [sprint({ startDate: 'not-a-date' })] })).toThrow(/date/i);
    expect(() => validateSprintPlan({ sprints: [sprint({ endDate: '2026-10-01T00:00:00.000Z' })] })).toThrow(/date/i);
    expect(() =>
      validateSprintPlan({ sprints: [sprint({ tasks: [{ title: 'T', priority: 'urgent' }] })] }),
    ).toThrow(/priority/i);
    expect(() =>
      validateSprintPlan({ sprints: [sprint({ tasks: [{ title: 'T', storyPoints: 9999 }] })] }),
    ).toThrow(/story points/i);
  });
  it('rejects non-objects, overlong strings and too many tasks', () => {
    expect(() => validateSprintPlan(null)).toThrow();
    expect(() => validateSprintPlan({ sprints: [sprint({ name: 'x'.repeat(300) })] })).toThrow(/256/);
    const many = Array.from({ length: 31 }, (_, i) => ({ title: `T${i}` }));
    expect(() => validateSprintPlan({ sprints: [sprint({ tasks: many })] })).toThrow(/task/i);
  });
  it('rejects sprints and task deadlines outside the session window before publish', () => {
    const window = { start: '2026-11-01T00:00:00.000Z', end: '2026-11-20T00:00:00.000Z' };
    expect(validateSprintPlan({ sprints: [sprint()] }, undefined, window).sprints).toHaveLength(1);
    expect(() => validateSprintPlan({ sprints: [sprint({ endDate: '2026-11-21T00:00:00.000Z' })] }, undefined, window))
      .toThrow(/session window/i);
    expect(() => validateSprintPlan(
      { sprints: [sprint({ tasks: [{ title: 'Late', dueDate: '2026-11-15T00:00:00.000Z' }] })] }, undefined, window,
    )).toThrow(/inside its sprint/i);
  });
  it('ignores unknown AI-invented fields instead of persisting them', () => {
    const plan = validateSprintPlan({ sprints: [sprint({ approved: true, score: 95 })] });
    expect(plan.sprints[0]).not.toHaveProperty('approved');
    expect(plan.sprints[0]).not.toHaveProperty('score');
  });
  it('replaces placeholder sprint names with a descriptive Vietnamese name', () => {
    const plan = validateSprintPlan({ sprints: [sprint({ name: 'Tên Sprint 1', goal: 'Thiết lập schema và API. Kiểm thử.' })] });
    expect(plan.sprints[0].name).toBe('Sprint 1 · Thiết lập schema và API');
    const fallback = validateSprintPlan({ sprints: [sprint({ name: 'Sprint name', goal: null })] });
    expect(fallback.sprints[0].name).toBe('Sprint 1 · Setup repo');
  });
  it('rejects text that drifts into a foreign script', () => {
    expect(() =>
      validateSprintPlan({ sprints: [sprint({ tasks: [{ title: 'Sửa lỗi kết nối तथा dữ liệu' }] })] }),
    ).toThrow(/Vietnamese/);
    expect(() =>
      validateSprintPlan({ sprints: [sprint({ goal: 'Xây dựng API và テスト' })] }),
    ).toThrow(/Vietnamese/);
  });
});
