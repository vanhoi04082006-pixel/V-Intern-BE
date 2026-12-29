import type { AiService } from '../ai/ai.service';
import type { AiInvocation } from '../ai/ai-invocation';
import { ReportSuggestions } from './report-suggestions';

function fixture(raw: unknown) {
  const generateStructuredWithRun = jest.fn(async (invocation: AiInvocation<unknown>) => ({
    data: invocation.request.validate(raw), run: { id: 'stored-run' },
  }));
  const acceptReadOnlyOutcome = jest.fn();
  const service = new ReportSuggestions({ generateStructuredWithRun, acceptReadOnlyOutcome } as unknown as AiService);
  return { service, generateStructuredWithRun, acceptReadOnlyOutcome };
}

it('only sends the audience and catalog to produce a plain-language outline', async () => {
  const draft = { suggestions: [{ title: 'Theo dõi tiến độ', purpose: 'Xác định sinh viên cần hỗ trợ',
    indicators: ['Số sinh viên tham gia','Tỷ lệ hoàn thành công việc'] }] };
  const { service, generateStructuredWithRun, acceptReadOnlyOutcome } = fixture(draft);
  await expect(service.propose('test-actor','instructor')).resolves.toEqual(draft);
  expect(generateStructuredWithRun.mock.calls[0][0].request.input).toEqual({
    audience: 'Giảng viên phụ trách đào tạo', allowedIndicators: expect.any(Array),
  });
  expect(acceptReadOnlyOutcome).toHaveBeenCalledWith('stored-run');
});

it('rejects invented counts and indicators outside the catalog', async () => {
  const { service } = fixture({ suggestions: [{ title:'Có 80 sinh viên',purpose:'Xem chi tiết',
    indicators: ['Số lượt mở cửa','Số sinh viên tham gia'] }] });
  await expect(service.propose('test-actor','leadership')).rejects.toThrow('Chưa tạo được gợi ý báo cáo');
});
