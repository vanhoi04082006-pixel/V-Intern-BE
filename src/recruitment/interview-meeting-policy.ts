import { BadRequestException, ConflictException } from '@nestjs/common';

/** Explicit media permission acknowledgement; never consent to undisclosed recording. */
export const MEETING_CONSENT_VERSION = 'interview-media-v2';
export const MEETING_POLICY_VERSION = 'interview-meeting-v2';
export type MeetingStatus = 'active' | 'paused' | 'left';
export type MeetingAction = 'join' | 'pause' | 'resume' | 'leave';
export interface MeetingIntent {
  requestId: string;
  action: MeetingAction;
  expectedVersion: number;
  consentVersion?: string;
}

/** Trust boundary: identity, interview timer, score and policy never come from this body. */
export function meetingIntent(raw: unknown): MeetingIntent {
  const invalid = (): never => { throw new BadRequestException({ code: 'MEETING_COMMAND_INVALID', message: 'Lệnh meeting không hợp lệ hoặc chưa xác nhận chính sách hiện hành.' }); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
  const value = raw as Record<string, unknown>;
  if (Object.keys(value).some(key => !['requestId', 'action', 'expectedVersion', 'consentVersion'].includes(key)) ||
    typeof value.requestId !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(value.requestId) ||
    typeof value.action !== 'string' || !['join', 'pause', 'resume', 'leave'].includes(value.action) ||
    !Number.isInteger(value.expectedVersion) || Number(value.expectedVersion) < 0 || Number(value.expectedVersion) > 2147483646 ||
    (value.action === 'join' ? value.consentVersion !== MEETING_CONSENT_VERSION : value.consentVersion !== undefined)) invalid();
  return { requestId: (value.requestId as string).toLowerCase(), action: value.action as MeetingAction,
    expectedVersion: value.expectedVersion as number, ...(value.action === 'join' ? { consentVersion: MEETING_CONSENT_VERSION } : {}) };
}

export function nextMeetingStatus(current: MeetingStatus | null, action: MeetingAction): MeetingStatus {
  if (action === 'join' && (current === null || current === 'active' || current === 'left')) return 'active';
  if (action === 'pause' && (current === 'active' || current === 'paused')) return 'paused';
  if (action === 'resume' && (current === 'active' || current === 'paused')) return 'active';
  if (action === 'leave' && current !== null) return 'left';
  throw new ConflictException({ code: 'MEETING_STATE_CHANGED', message: 'Trạng thái meeting đã thay đổi. Hãy tải lại phiên trước khi tiếp tục.' });
}
