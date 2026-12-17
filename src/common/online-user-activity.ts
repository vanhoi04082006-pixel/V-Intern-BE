import { createHmac, randomBytes } from 'node:crypto';

/** Recent authenticated HTTP completions on one API process, not connected sessions. */
export class OnlineUserActivity {
  private readonly salt = randomBytes(32);
  private readonly subjects = new Map<string, number>();
  private uncertainUntil = 0;
  private nextCapacitySweep = 0;
  private readonly began: number;

  constructor(private readonly clock = () => performance.now(), private readonly windowMs = 300000, private readonly capacity = 50000) {
    if (!Number.isSafeInteger(windowMs) || windowMs < 1000 || windowMs > 3600000 || !Number.isSafeInteger(capacity) || capacity < 1 || capacity > 100000) throw Error('Invalid online activity bounds');
    this.began = clock();
  }

  observe(subject: unknown): void {
    if (typeof subject !== 'string' || subject.length < 1 || subject.length > 128) return;
    const now = this.clock(), key = createHmac('sha256', this.salt).update(subject).digest('hex');
    if (this.subjects.has(key)) { this.subjects.set(key, now + this.windowMs); return; }
    if (this.subjects.size >= this.capacity && now >= this.nextCapacitySweep) { this.prune(now); this.nextCapacitySweep = now + 1000; }
    if (this.subjects.size >= this.capacity) { this.uncertainUntil = now + this.windowMs; return; }
    this.subjects.set(key, now + this.windowMs);
  }

  snapshot() {
    const now = this.clock(); this.prune(now);
    const saturated = now < this.uncertainUntil;
    return { estimate: saturated ? null : this.subjects.size, trackedLowerBound: this.subjects.size, saturated,
      scope: 'api_process', windowMs: this.windowMs, observedForMs: Math.max(0, Math.min(this.windowMs, now - this.began)),
      definition: 'Distinct accounts with a completed authenticated HTTP request within windowMs on this API process; not connected sessions or whole-system online users' };
  }

  toJSON() { return this.snapshot(); }

  private prune(now: number): void {
    for (const [key, expiresAt] of this.subjects) if (expiresAt <= now) this.subjects.delete(key);
  }
}
