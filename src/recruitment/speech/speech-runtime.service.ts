import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { speechOptions } from './speech-configuration';
import { SpeechProvider } from './speech-provider';
import { SpeechTransportError } from './speech-http';

type Capabilities = { stt: Awaited<ReturnType<SpeechProvider['probe']>>; tts: Awaited<ReturnType<SpeechProvider['probe']>> };

@Injectable()
export class SpeechRuntimeService implements OnModuleDestroy {
  private readonly stt: SpeechProvider;
  private readonly tts: SpeechProvider;
  private readonly shutdown = new AbortController();
  private cached: Capabilities | null = null;
  private expiresAt = 0;
  private pending: Promise<Capabilities> | null = null;
  readonly requestTimeoutMs: number;
  readonly sttDescription: { provider: string; configuredModel: string | null; configured: boolean };
  readonly ttsDescription: { provider: string; configuredModel: string | null; configured: boolean };
  readonly ttsConfigured: boolean;

  constructor(config: ConfigService) {
    const stt = speechOptions(config, 'stt'), tts = speechOptions(config, 'tts');
    this.stt = new SpeechProvider('stt', stt); this.tts = new SpeechProvider('tts', tts);
    this.requestTimeoutMs = stt.timeoutMs ?? 30000;
    this.sttDescription = Object.freeze({ provider: stt.provider, configuredModel: stt.configuredModel ?? null, configured: stt.provider !== 'disabled' });
    this.ttsDescription = Object.freeze({ provider: tts.provider, configuredModel: tts.voice ?? null, configured: tts.provider !== 'disabled' });
    this.ttsConfigured = this.ttsDescription.configured;
  }
  private signal(parent?: AbortSignal) {
    if (this.shutdown.signal.aborted) throw new SpeechTransportError('SPEECH_CANCELLED');
    return parent ? AbortSignal.any([parent, this.shutdown.signal]) : this.shutdown.signal;
  }
  async status(): Promise<Capabilities> {
    const signal = this.signal();
    if (this.cached && Date.now() < this.expiresAt) return this.cached;
    if (this.pending) return this.pending;
    const pending = Promise.all([this.stt.probe(signal), this.tts.probe(signal)]).then(([stt, tts]) => {
      if (this.shutdown.signal.aborted) throw new SpeechTransportError('SPEECH_CANCELLED');
      const result = { stt, tts }; this.cached = result; this.expiresAt = Date.now() + 10000; return result;
    }).finally(() => { this.pending = null; });
    this.pending = pending; return pending;
  }
  async transcribe(audio: Buffer, language: string, parent?: AbortSignal) {
    return this.stt.transcribe(audio, language, this.signal(parent));
  }
  async synthesize(text: string, parent?: AbortSignal) {
    return this.tts.synthesize(text, this.signal(parent));
  }
  onModuleDestroy() {
    this.shutdown.abort(); this.cached = null;
  }
}
