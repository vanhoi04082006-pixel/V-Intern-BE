import { meetingIntent, nextMeetingStatus, MEETING_CONSENT_VERSION } from './interview-meeting-policy';

const id = '00000000-0000-4000-8000-000000000001';
describe('Interview meeting control contract', () => {
  it('requires explicit current consent and a stable intent identity on join', () => {
    expect(meetingIntent({ requestId: id, action: 'join', expectedVersion: 0, consentVersion: MEETING_CONSENT_VERSION }))
      .toEqual({ requestId: id, action: 'join', expectedVersion: 0, consentVersion: MEETING_CONSENT_VERSION });
    for (const consentVersion of [undefined, 'old', false]) {
      expect(() => meetingIntent({ requestId: id, action: 'join', expectedVersion: 0, consentVersion })).toThrow();
    }
  });
  it('rejects forged authority, unbounded values, invalid IDs and unknown commands', () => {
    for (const change of [{ userId: id }, { requestId: 'not-uuid' }, { expectedVersion: -1 }, { expectedVersion: 1.5 },
      { expectedVersion: 2147483647 }, { action: 'pass' }, { action: ['pause'] }, { transcript: 'private' }, { consentVersion: MEETING_CONSENT_VERSION }]) {
      expect(() => meetingIntent({ requestId: id, action: 'pause', expectedVersion: 1, ...change })).toThrow();
    }
  });
  it('normalizes UUID casing without changing intent contents', () => {
    const upper = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
    expect(meetingIntent({ requestId: upper, action: 'pause', expectedVersion: 1 }).requestId).toBe(upper.toLowerCase());
  });
  it('never starts a new meeting through resume or pause', () => {
    for (const action of ['pause', 'resume', 'leave'] as const) expect(() => nextMeetingStatus(null, action)).toThrow();
    expect(nextMeetingStatus(null, 'join')).toBe('active');
  });
  it('has explicit pause, rejoin and leave transitions, with no automatic interview decision', () => {
    expect(nextMeetingStatus('active', 'pause')).toBe('paused');
    expect(nextMeetingStatus('paused', 'resume')).toBe('active');
    expect(nextMeetingStatus('active', 'leave')).toBe('left');
    expect(nextMeetingStatus('paused', 'leave')).toBe('left');
    expect(nextMeetingStatus('left', 'join')).toBe('active');
    expect(() => nextMeetingStatus('left', 'resume')).toThrow();
    expect(() => nextMeetingStatus('paused', 'join')).toThrow();
  });
  it('permits no-op repeated controls without inventing a new transition', () => {
    expect(nextMeetingStatus('active', 'join')).toBe('active');
    expect(nextMeetingStatus('active', 'resume')).toBe('active');
    expect(nextMeetingStatus('paused', 'pause')).toBe('paused');
    expect(nextMeetingStatus('left', 'leave')).toBe('left');
  });
});
