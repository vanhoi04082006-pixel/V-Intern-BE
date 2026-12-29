import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';
import { AiInvalidResponseError } from '../ai/ai-errors';
import { AiService } from '../ai/ai.service';

export const reportAudiences = ['instructor','leadership','administrator'] as const;
export type ReportAudience = typeof reportAudiences[number];
const audienceLabels: Record<ReportAudience, string> = {
  instructor: 'Giảng viên phụ trách đào tạo',
  leadership: 'Lãnh đạo theo dõi kết quả đào tạo',
  administrator: 'Quản trị viên điều phối chương trình thực tập',
};
const indicators = ['Số sinh viên tham gia','Tỷ lệ hoàn thành công việc','Tỷ lệ đúng hạn',
  'Số bài nộp','Điểm đánh giá đã chốt','Số sinh viên cần hỗ trợ','Số chứng nhận đã cấp'] as const;
const nonTechnical = z.string().trim().min(5).max(160)
  .refine(text => !/\d|\b(agent|token|prompt|API|model|payload|LLM|GPT|workflow)\b/i.test(text));
const suggestion = z.object({
  title: nonTechnical,
  purpose: nonTechnical,
  indicators: z.array(z.enum(indicators)).min(2).max(4).refine(items => new Set(items).size === items.length),
}).strict();
const output = z.object({ suggestions: z.array(suggestion).min(1).max(3) }).strict();

@Injectable()
export class ReportSuggestions {
  constructor(private readonly ai: AiService) {}

  async propose(actorId: string, audience: ReportAudience) {
    try {
      const result = await this.ai.generateStructuredWithRun({
        feature: 'report-suggestions', userId: actorId, resourceType: 'report_suggestion', resourceId: audience,
        promptVersion: 'report-suggestion-v1', maxRetries: 0,
        request: {
          task: 'report-suggestions', schemaName: 'report_suggestions',
          systemPrompt: 'Bạn hỗ trợ quản lý đào tạo. Gợi ý mẫu báo cáo ngắn bằng tiếng Việt theo đối tượng nhận. Mỗi mẫu gồm title, purpose và indicators trong danh sách cho phép. Chỉ đề xuất tên chỉ số, không đưa số liệu, dữ liệu cá nhân hoặc thuật ngữ kỹ thuật. Trả đối tượng JSON có khóa suggestions.',
          input: { audience: audienceLabels[audience], allowedIndicators: indicators },
          modelOptions: { maxOutputTokens: 800 },
          validate: raw => {
            const parsed = output.safeParse(raw);
            if (!parsed.success) throw new AiInvalidResponseError('report_suggestions');
            return parsed.data;
          },
        },
      });
      await this.ai.acceptReadOnlyOutcome(result.run.id);
      return result.data;
    } catch {
      throw new ServiceUnavailableException({ code: 'REPORT_SUGGESTIONS_UNAVAILABLE', message: 'Chưa tạo được gợi ý báo cáo. Bạn có thể thử lại.' });
    }
  }
}
