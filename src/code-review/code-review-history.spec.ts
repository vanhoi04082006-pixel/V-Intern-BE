import { codeReviewHistory, reviewHistoryPage } from './code-review-history';

it('strictly validates bounded pages and review-state filters without accepting query arrays or SQL fragments', () => {
  expect(reviewHistoryPage({ page: '3', pageSize: '25', status: 'failed' })).toEqual({ page: 3, pageSize: 25, status: 'failed' });
  for (const query of [{ page: '0' }, { page: ['1'] }, { pageSize: '1000' }, { status: "failed';DELETE" }, { secret: 'x' }]) {
    expect(() => reviewHistoryPage(query)).toThrow();
  }
});

it('reads complete SQL counts and page offsets with bound submission/status and no private payload or lease', async () => {
  const query = jest.fn().mockResolvedValueOnce([{ total: '63' }]).mockResolvedValueOnce([
    { id: 'review', submissionId: 'submission', status: 'failed', errorCode: 'AI_UNAVAILABLE', aiRunId: 'ai',
      model: 'configured-model', provider: 'mock', headSha: 'a'.repeat(40), createdAt: new Date(), completedAt: null },
  ]);
  const result = await codeReviewHistory({ query }, 'submission', { page: '3', pageSize: '25', status: 'failed' });
  expect(result).toMatchObject({ total: 63, page: 3, pageSize: 25, items: [{ id: 'review', aiRunId: 'ai' }] });
  expect(query.mock.calls[0][1]).toEqual(['submission', 'failed']);
  expect(query.mock.calls[1][1]).toEqual(['submission', 'failed', 50, 25]);
  expect(query.mock.calls[1][0]).toContain('OFFSET @2 ROWS FETCH NEXT @3 ROWS ONLY');
  expect(query.mock.calls.map(call => call[0]).join(' ')).not.toMatch(/TOP\(|r\.\*|leaseId|resultJson|evidenceJson|summary|email|promptText/i);
});

it('refuses unsafe SQL count conversions instead of displaying an invented total', async () => {
  await expect(codeReviewHistory({ query: jest.fn().mockResolvedValueOnce([{ total: '9007199254740992' }]) }, 'submission', {})).rejects.toThrow();
});
