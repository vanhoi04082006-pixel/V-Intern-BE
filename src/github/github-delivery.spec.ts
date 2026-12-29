import { GithubRepositoriesService } from './github-repositories.service';

const session = 'session';
const actor = 'instructor';
const reviewedSha = 'a'.repeat(40);
const mergedSha = 'b'.repeat(40);
const releaseSha = 'c'.repeat(40);
function fixture(options: { changedHead?: boolean; mergeable?: boolean; merged?: boolean; compare?: string; integrationResult?: string } = {}) {
  const task = { id: 'task', code: 'FE-01', title: 'Form', assignee: 'Student', status: 'done',
    submissionStatus: 'approved', pullNumber: 4, repositoryId: 2, headSha: reviewedSha };
  const query = jest.fn(async (sql: string) => {
    if (sql.includes('leadInstructorId')) return [{ id: session, leadInstructorId: actor }];
    if (sql.includes('FROM session_repositories')) return [{ status: 'ready', repoId: 2, ownerLogin: 'school', repoName: 'work', defaultBranch: 'main', ownerUserId: actor }];
    if (sql.includes('FROM tasks t')) return [task];
    if (sql.includes('INSERT INTO session_product_handovers')) return [{ commitSha: releaseSha, evidence: 'checked', confirmedAt: new Date() }];
    return [];
  });
  const call = jest.fn(async (endpoint: string) => {
    if (endpoint.includes('/branches/')) return { protected: true, commit: { sha: releaseSha } };
    if (endpoint.includes('/compare/')) return { status: options.compare ?? 'ahead' };
    if (endpoint.includes('/check-runs')) {
      const checks = endpoint.includes(releaseSha) && options.integrationResult
        ? [{ status: 'completed', conclusion: options.integrationResult }]
        : [];
      return { total_count: checks.length, check_runs: checks };
    }
    if (endpoint.includes('/pulls/')) return {
      base: { ref: 'main' }, head: { sha: options.changedHead ? 'd'.repeat(40) : reviewedSha },
      state: options.merged === false ? 'open' : 'closed', mergeable: options.mergeable ?? true,
      merged: options.merged !== false, merge_commit_sha: mergedSha,
    };
    return { id: 2, default_branch: 'main' };
  });
  const db = { query, transaction: async (work: (em: { query: typeof query }) => Promise<unknown>) => work({ query }) };
  const service = new GithubRepositoriesService(db as never, { token: async () => ({ token: 'test' }) } as never, { call } as never, {} as never, {} as never, {} as never, {} as never);
  return { service, query, call };
}

it('shows merge conflicts and identifies a newly pushed, unreviewed commit', async () => {
  const blocked = fixture({ merged: false, mergeable: false });
  expect((await blocked.service.delivery(session, actor)).pullRequests[0]?.state).toBe('conflict');
  const updated = fixture({ changedHead: true, merged: false, mergeable: false });
  expect((await updated.service.delivery(session, actor)).pullRequests[0]).toMatchObject({ state: 'updated', conflicts: true });
});

it('rejects a release whose merged result is missing from the current branch', async () => {
  const { service, query } = fixture({ compare: 'diverged' });
  await expect(service.confirmDelivery(session, actor, releaseSha, 'Test and README verified')).rejects.toThrow(/ghép/);
  expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO session_product_handovers'))).toBe(false);
});

it('records the inspected release commit only after confirming merged ancestry', async () => {
  const { service, call } = fixture();
  await expect(service.confirmDelivery(session, actor, releaseSha, 'Test and README verified')).resolves.toMatchObject({ commitSha: releaseSha });
  expect(call).toHaveBeenCalledWith(expect.stringContaining(`${mergedSha}...${releaseSha}`), 'test');
});

it('blocks handover when a check fails on the assembled commit', async () => {
  const { service, query, call } = fixture({ integrationResult: 'failure' });
  await expect(service.confirmDelivery(session, actor, releaseSha, 'Test and README verified')).rejects.toThrow(/có lỗi/);
  expect(call).toHaveBeenCalledWith(expect.stringContaining(`/commits/${releaseSha}/check-runs`), 'test');
  expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO session_product_handovers'))).toBe(false);
});
