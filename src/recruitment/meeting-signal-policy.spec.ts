import { MEETING_SIGNAL_POLICY, meetingSignalTimestampAllowed, readMeetingSignal, readMeetingSignalConsent } from './meeting-signal-policy';

const signal = { id: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA', type: 'tab_hidden',
  observedAt: '2026-12-15T08:02:03.123Z', roomVersion: 3, consentVersion: 1 };
const consent = { granted: true, policyVersion: MEETING_SIGNAL_POLICY, roomVersion: 3, consentVersion: 0 };

describe('meeting browser signal policy', () => {
  it('accepts only the scoped event envelope and normalizes its id', () => {
    expect(readMeetingSignal(signal)).toEqual({ ...signal, id: signal.id.toLowerCase() });
  });

  it.each(['screen_share_monitor', 'screen_share_window', 'screen_share_browser', 'screen_share_unknown', 'screen_share_stopped'])('accepts only finite display metadata: %s', type => {
    expect(readMeetingSignal({ ...signal, type })?.type).toBe(type);
    expect(readMeetingSignal({ ...signal, type, windowTitle: 'private' })).toBeNull();
    expect(readMeetingSignal({ ...signal, type, screenshot: 'excluded' })).toBeNull();
  });

  it.each([
    { id: 'aaaaaaaa-aaaa-1aaa-8aaa-aaaaaaaaaaaa' }, { type: 'phone_detected' }, { type: 'camera_started' },
    { observedAt: '2026-02-30T08:02:03.123Z' }, { observedAt: '2026-12-15T08:02:03+00:00' },
    { roomVersion: 0 }, { consentVersion: 0 }, { consentVersion: '1' }, { consentVersion: 2147483648 },
    { transcript: 'excluded' }, { userId: 'excluded' }, { score: 100 },
  ])('rejects unexpected fields or values %j', change => {
    expect(readMeetingSignal({ ...signal, ...change })).toBeNull();
  });

  it('requires explicit consent, the known policy and the expected revision', () => {
    expect(readMeetingSignalConsent(consent)).toEqual({ granted: true, roomVersion: 3, consentVersion: 0 });
    expect(readMeetingSignalConsent({ ...consent, granted: false, consentVersion: 1 })).toEqual({ granted: false, roomVersion: 3, consentVersion: 1 });
    for (const change of [{ granted: 'false' }, { policyVersion: 'browser-signals-v1' }, { policyVersion: 'old' }, { consentVersion: -1 }, { consentVersion: 2147483647 }, { actorId: signal.id }]) {
      expect(readMeetingSignalConsent({ ...consent, ...change })).toBeNull();
    }
  });

  it('limits delayed and future timestamps using server receive time', () => {
    const at = Date.parse(signal.observedAt);
    expect(meetingSignalTimestampAllowed(signal.observedAt, new Date(at - 30000))).toBe(true);
    expect(meetingSignalTimestampAllowed(signal.observedAt, new Date(at - 30001))).toBe(false);
    expect(meetingSignalTimestampAllowed(signal.observedAt, new Date(at + 600000))).toBe(true);
    expect(meetingSignalTimestampAllowed(signal.observedAt, new Date(at + 600001))).toBe(false);
  });
});
