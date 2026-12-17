import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';

export const textHash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const invalid = (): never => { throw new BadRequestException({ code: 'MEETING_TURN_INVALID', message: 'Nội dung lượt trả lời không hợp lệ.' }); };
const uuid = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value)) invalid();
  return (value as string).toLowerCase();
};
function body(raw: unknown, keys: string[]) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
  const value = raw as Record<string, unknown>;
  if (Object.keys(value).some(key => !keys.includes(key)) || !Number.isInteger(value.expectedVersion) ||
    Number(value.expectedVersion) < 1 || Number(value.expectedVersion) > 2147483646) invalid();
  return value;
}
export function meetingDraft(raw: unknown) {
  const value = body(raw, ['requestId', 'questionId', 'kind', 'expectedVersion', 'text']);
  if (!['main', 'follow_up'].includes(String(value.kind)) || typeof value.kind !== 'string' || typeof value.text !== 'string' ||
    !value.text.trim() || value.text.length > 5000) invalid();
  return { requestId: uuid(value.requestId), questionId: uuid(value.questionId), kind: value.kind as 'main' | 'follow_up',
    expectedVersion: value.expectedVersion as number, text: (value.text as string).trim() };
}
export function meetingConfirmation(raw: unknown) {
  const value = body(raw, ['expectedVersion', 'transcriptHash']);
  if (typeof value.transcriptHash !== 'string' || !/^[a-f0-9]{64}$/.test(value.transcriptHash)) invalid();
  return { expectedVersion: value.expectedVersion as number, transcriptHash: value.transcriptHash as string };
}
