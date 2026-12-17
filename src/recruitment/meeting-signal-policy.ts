export const MEETING_SIGNAL_POLICY = 'browser-signals-v2';
export const MEETING_SIGNAL_LIMIT = 256;
export const MEETING_SIGNAL_RETENTION_DAYS = 7;

export const meetingSignalTypes = [
  'tab_hidden', 'tab_visible', 'window_blurred', 'window_focused',
  'reconnected',
  'screen_share_monitor', 'screen_share_window', 'screen_share_browser', 'screen_share_unknown', 'screen_share_stopped',
] as const;
export type MeetingSignalType = typeof meetingSignalTypes[number];

const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const utcTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const validVersion = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2147483647;

export function readMeetingSignal(value: unknown) {
  if (!plain(value) || Object.keys(value).some(key => !['id', 'type', 'observedAt', 'roomVersion', 'consentVersion'].includes(key))) return null;
  const { id, type, observedAt, roomVersion, consentVersion } = value;
  if (typeof id !== 'string' || !uuid.test(id) || !meetingSignalTypes.includes(type as MeetingSignalType) || !validVersion(roomVersion)
    || !validVersion(consentVersion)
    || typeof observedAt !== 'string' || !utcTime.test(observedAt)) return null;
  const date = new Date(observedAt);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== observedAt) return null;
  return { id: id.toLowerCase(), type: type as MeetingSignalType, observedAt, roomVersion, consentVersion };
}

export function readMeetingSignalConsent(value: unknown) {
  if (!plain(value) || Object.keys(value).some(key => !['granted', 'policyVersion', 'roomVersion', 'consentVersion'].includes(key))) return null;
  const { granted, policyVersion, roomVersion, consentVersion } = value;
  if (typeof granted !== 'boolean' || policyVersion !== MEETING_SIGNAL_POLICY || !validVersion(roomVersion)
    || typeof consentVersion !== 'number' || !Number.isSafeInteger(consentVersion) || consentVersion < 0 || consentVersion >= 2147483647) return null;
  return { granted, roomVersion, consentVersion };
}

export function meetingSignalTimestampAllowed(observedAt: string, receivedAt: Date) {
  const age = receivedAt.getTime() - Date.parse(observedAt);
  return age >= -30000 && age <= 600000;
}
