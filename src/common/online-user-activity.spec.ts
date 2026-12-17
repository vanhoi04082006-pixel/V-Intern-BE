import { OnlineUserActivity } from './online-user-activity';

it('counts distinct completed activity, expires at the boundary and restarts empty', () => {
  let now = 0; const activity = new OnlineUserActivity(() => now, 1000, 2);
  activity.observe('private-first'); activity.observe('private-first');
  expect(activity.snapshot()).toMatchObject({ estimate: 1, saturated: false, observedForMs: 0 });
  now = 500; activity.observe('private-second'); now = 1000;
  expect(activity.snapshot().estimate).toBe(1); now = 1500;
  expect(activity.snapshot().estimate).toBe(0);
  expect(new OnlineUserActivity().snapshot().estimate).toBe(0);
  expect(JSON.stringify(activity)).not.toContain('private');
});

it('reports a lower bound rather than a false exact count after capacity overflow', () => {
  let now = 0; const activity = new OnlineUserActivity(() => now, 1000, 1);
  activity.observe('first'); activity.observe('overflow');
  expect(activity.snapshot()).toMatchObject({ estimate: null, trackedLowerBound: 1, saturated: true });
  now = 1000; expect(activity.snapshot()).toMatchObject({ estimate: 0, saturated: false });
});

it('rejects invalid bounds and ignores untrusted malformed identifiers', () => {
  for (const args of [[0, 1], [1000, 0], [Infinity, 1], [1000, 100001]]) expect(() => new OnlineUserActivity(() => 0, ...args as [number, number])).toThrow();
  const activity = new OnlineUserActivity(); for (const value of [null, undefined, 1, {}, '', 'x'.repeat(129)]) activity.observe(value);
  expect(activity.snapshot().estimate).toBe(0);
});
