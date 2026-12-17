import { MeetingMediaRegistry } from './meeting-media.registry';

describe('Owned meeting media cancellation', () => {
  it('releases finished and failed operations without retaining their controllers', async () => {
    const registry = new MeetingMediaRegistry();
    expect(await registry.run('session', async () => 5)).toBe(5); expect(registry.activeCount).toBe(0);
    await expect(registry.run('session', async () => { throw Error('Synthetic failure'); })).rejects.toThrow('Synthetic failure');
    expect(registry.activeCount).toBe(0);
  });
  it('cancels only the requested session and cleans up after the actual operation settles', async () => {
    const registry = new MeetingMediaRegistry();
    const held = (session: string) => registry.run(session, signal => new Promise<void>(resolve => { signal.addEventListener('abort', () => resolve(), { once: true }); }));
    const first = held('SESSION-A'), second = held('session-b'); expect(registry.activeCount).toBe(2);
    registry.cancelSession('session-a'); await first; expect(registry.activeCount).toBe(1);
    registry.onModuleDestroy(); await second; expect(registry.activeCount).toBe(0);
    await expect(registry.run('session', async () => true)).rejects.toMatchObject({ code: 'SPEECH_CANCELLED' });
  });
  it('never dispatches an already cancelled parent operation or leaks its arbitrary reason', async () => {
    const registry = new MeetingMediaRegistry(), parent = new AbortController(); parent.abort('PRIVATE_REASON'); let called = false;
    await expect(registry.run('session', async () => { called = true; }, parent.signal)).rejects.toMatchObject({ code: 'SPEECH_CANCELLED' });
    expect(called).toBe(false); expect(registry.activeCount).toBe(0);
  });
});
