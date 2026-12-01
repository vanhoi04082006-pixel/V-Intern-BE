import { ConflictException } from "@nestjs/common";
import { AiInvalidResponseError } from "../ai/ai-errors";

export const INTERVIEWER_OUTPUT_SCHEMA = {
  type: "object",
  properties: { message: { type: "string" } },
  required: ["message"],
  additionalProperties: false,
};

/** Only delivery outages may degrade to a reviewed snapshot; never bypass cancellation or budget controls. */
export function canUsePlannedQuestion(errorCode: string): boolean {
  return ['AI_PROVIDER_TIMEOUT', 'AI_PROVIDER_UNAVAILABLE', 'AI_PROVIDER_RATE_LIMITED'].includes(errorCode);
}

export function validateInterviewerResponse(raw: unknown): { message: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new AiInvalidResponseError("Invalid interviewer response.");
  const v = raw as Record<string, unknown>;
  if (
    Object.keys(v).some((k) => k !== "message") ||
    typeof v.message !== "string" ||
    v.message.trim().length < 10 ||
    v.message.length > 2000
  )
    throw new AiInvalidResponseError("Invalid interviewer message.");
  return { message: v.message.trim() };
}

/* Lời chào chỉ được xuất hiện ở lượt đầu. Các mẫu dưới đây neo ở đầu câu
 * (anchored) và chỉ cắt đúng một câu chào/giới thiệu, không đụng nội dung
 * câu hỏi phía sau. */
const LEADING_GREETING_PATTERNS: RegExp[] = [
  /^\s*(?:xin chào|chào bạn|chào em|chào anh|chào chị|hello|hi there|hi)\b[^\n.!?]{0,100}[.!?]\s*/i,
  /^\s*(?:rất vui được gặp|mình là|tôi là)\s+(?:người phỏng vấn|interviewer)\b[^\n.!?]{0,100}[.!?]\s*/i,
  /^\s*(?:cảm ơn bạn đã tham gia|chào mừng bạn đến với)\b[^\n.!?]{0,140}[.!?]\s*/i,
];

/** Bỏ tối đa 2 câu chào mở đầu; giữ nguyên câu hỏi thật phía sau. */
export function stripLeadingGreeting(message: string): string {
  let out = message.trim();
  for (let i = 0; i < 2; i++) {
    let changed = false;
    for (const pattern of LEADING_GREETING_PATTERNS) {
      const next = out.replace(pattern, "");
      if (next !== out && next.trim().length >= 20) {
        out = next.trim();
        changed = true;
        break;
      }
    }
    if (!changed) break;
  }
  return out;
}

/** Câu chào tất định do backend soạn — LLM chỉ sinh nội dung câu hỏi. */
export function openingGreeting(role: string | null | undefined): string {
  const label = role ? `vị trí ${role}` : "buổi phỏng vấn";
  return `Xin chào! Tôi là người phỏng vấn AI của V-Intern. Chúng ta bắt đầu buổi phỏng vấn cho ${label}.`;
}

export function assertCurrentQuestion(
  questions: Array<{ id: string; position: number }>,
  answeredIds: Set<string>,
  questionId: string,
): void {
  const next = [...questions]
    .sort((a, b) => a.position - b.position)
    .find((q) => !answeredIds.has(q.id.toLowerCase()));
  if (!next || next.id.toLowerCase() !== questionId.toLowerCase())
    throw new ConflictException({
      code: "INTERVIEW_TURN_CHANGED",
      message:
        "Hãy trả lời câu hiện tại; câu đã gửi được giữ nguyên trong hội thoại.",
    });
}
