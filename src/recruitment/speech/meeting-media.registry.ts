import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { SpeechTransportError } from './speech-http';

/** Boot-local cancellation handles only. SQL remains the durable lease/generation authority. */
@Injectable()
export class MeetingMediaRegistry implements OnModuleDestroy {
  private readonly active = new Map<string, Set<AbortController>>();
  private stopping = false;
  get activeCount() { return [...this.active.values()].reduce((count, controllers) => count + controllers.size, 0); }
  async run<T>(sessionId: string, work: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal): Promise<T> {
    if (this.stopping || parent?.aborted) throw new SpeechTransportError('SPEECH_CANCELLED');
    const key = sessionId.toLowerCase(), controller = new AbortController(), controllers = this.active.get(key) ?? new Set<AbortController>();
    controllers.add(controller); this.active.set(key, controllers);
    const signal = parent ? AbortSignal.any([controller.signal, parent]) : controller.signal;
    try { return await work(signal); }
    finally { controllers.delete(controller); if (!controllers.size) this.active.delete(key); }
  }
  cancelSession(sessionId: string) {
    for (const controller of this.active.get(sessionId.toLowerCase()) ?? []) controller.abort();
  }
  onModuleDestroy() {
    this.stopping = true;
    for (const controllers of this.active.values()) for (const controller of controllers) controller.abort();
  }
}
