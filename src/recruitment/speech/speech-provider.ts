import { randomUUID } from 'node:crypto';
import { inspectWave } from './audio-wave';
import { createSpeechHttp, SpeechTransportError } from './speech-http';

export interface SpeechProviderOptions {
  provider: string; endpoint?: string; token?: string; networks?: unknown;
  timeoutMs?: number; voice?: string; configuredModel?: string;
}
const json = (buffer: Buffer): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* Provider bodies never become error messages or logs. */ }
  throw new SpeechTransportError('SPEECH_RESPONSE_INVALID');
};

/** Protocol adapters only. Production speech methods require owned-turn authorization in the domain service. */
export class SpeechProvider {
  private readonly http: ReturnType<typeof createSpeechHttp> | null;
  private readonly timeoutMs: number;
  constructor(readonly role: 'stt' | 'tts', private readonly options: SpeechProviderOptions) {
    const expected = role === 'stt' ? 'whispercpp' : 'piper_http';
    this.timeoutMs = options.timeoutMs ?? 30000;
    if (![expected, 'disabled'].includes(options.provider) || !Number.isInteger(this.timeoutMs) || this.timeoutMs < 1 || this.timeoutMs > 120000 ||
      (options.configuredModel !== undefined && !/^[a-z\d][a-z\d_.:-]{0,127}$/i.test(options.configuredModel)) ||
      (options.voice !== undefined && !/^[a-z\d][a-z\d_.-]{0,127}$/i.test(options.voice)) ||
      (options.token !== undefined && !/^[\x21-\x7e]{1,2048}$/.test(options.token))) throw new SpeechTransportError('SPEECH_CONFIG_INVALID');
    if (options.provider === 'disabled') { this.http = null; return; }
    if (!options.endpoint) throw new SpeechTransportError('SPEECH_CONFIG_INVALID');
    this.http = createSpeechHttp(options.endpoint, role === 'stt' ? ['/health', '/inference'] : ['/info', '/synthesize'], options.networks);
  }
  private ready(role: 'stt' | 'tts', signal?: AbortSignal) {
    if (!this.http) throw new SpeechTransportError('SPEECH_DISABLED');
    if (role !== this.role) throw new SpeechTransportError('SPEECH_REQUEST_INVALID');
    if (signal?.aborted) throw new SpeechTransportError('SPEECH_CANCELLED');
    return this.http;
  }
  async probe(signal?: AbortSignal) {
    const base = { provider: this.options.provider, configured: !!this.http, configuredModel: this.options.configuredModel ?? this.options.voice ?? null, observedModel: null as string | null };
    if (!this.http) return { ...base, available: false, errorCode: 'SPEECH_DISABLED' };
    try {
      const response = json(await this.http(this.role === 'stt' ? '/health' : '/info', { method: 'GET', responseType: 'json',
        token: this.options.token, timeoutMs: Math.min(this.timeoutMs, 3000), signal }));
      if (this.role === 'stt' && response.status !== 'ok') throw new SpeechTransportError('SPEECH_UNAVAILABLE');
      if (this.role === 'tts') {
        if (typeof response.name !== 'string' || !/^[a-z\d][a-z\d_.-]{0,127}$/i.test(response.name)) throw new SpeechTransportError('SPEECH_RESPONSE_INVALID');
        if (!this.options.voice || this.options.voice === response.name) base.observedModel = response.name;
      }
      return { ...base, available: true, errorCode: null };
    } catch (error) { return { ...base, available: false, errorCode: error instanceof SpeechTransportError ? error.code : 'SPEECH_UNAVAILABLE' }; }
  }
  async transcribe(audio: Buffer, language: string, signal?: AbortSignal) {
    const http = this.ready('stt', signal);
    if (!['vi', 'en', 'auto'].includes(language)) throw new SpeechTransportError('SPEECH_REQUEST_INVALID');
    let info: ReturnType<typeof inspectWave>;
    try { info = inspectWave(audio, 'input'); } catch { throw new SpeechTransportError('SPEECH_AUDIO_INVALID'); }
    if (!info.hasSignal) throw new SpeechTransportError('SPEECH_AUDIO_SILENT');
    const boundary = 'vintern-' + randomUUID(), parts: Buffer[] = [];
    for (const [name, value] of Object.entries({ language, response_format: 'json', temperature: '0.0', temperature_inc: '0.0' }))
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="answer.wav"\r\nContent-Type: audio/wav\r\n\r\n`), audio, Buffer.from(`\r\n--${boundary}--\r\n`));
    const start = performance.now(), response = json(await http('/inference', { method: 'POST', body: Buffer.concat(parts),
      contentType: 'multipart/form-data; boundary=' + boundary, responseType: 'json', token: this.options.token, timeoutMs: this.timeoutMs, signal }));
    if (typeof response.text !== 'string' || response.text.length > 5000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(response.text))
      throw new SpeechTransportError('SPEECH_RESPONSE_INVALID');
    const text = response.text.trim(); if (!text) throw new SpeechTransportError('SPEECH_TRANSCRIPT_EMPTY');
    return { text, provider: 'whispercpp', model: null, configuredModel: this.options.configuredModel ?? null, confidence: null,
      audioDurationMs: info.durationMs, executionMs: Math.round((performance.now() - start) * 10) / 10 };
  }
  async synthesize(text: string, signal?: AbortSignal) {
    const http = this.ready('tts', signal);
    if (typeof text !== 'string' || !text.trim() || text.length > 2500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text))
      throw new SpeechTransportError('SPEECH_REQUEST_INVALID');
    const start = performance.now(), audio = await http('/synthesize', { method: 'POST',
      body: Buffer.from(JSON.stringify({ text, ...(this.options.voice ? { voice: this.options.voice } : {}) })), contentType: 'application/json',
      responseType: 'wav', token: this.options.token, timeoutMs: this.timeoutMs, signal });
    let info: ReturnType<typeof inspectWave>;
    try { info = inspectWave(audio, 'output'); } catch { throw new SpeechTransportError('SPEECH_RESPONSE_INVALID'); }
    if (!info.hasSignal) throw new SpeechTransportError('SPEECH_RESPONSE_INVALID');
    return { audio, contentType: 'audio/wav', provider: 'piper_http', model: null, configuredVoice: this.options.voice ?? null,
      audioDurationMs: info.durationMs, executionMs: Math.round((performance.now() - start) * 10) / 10 };
  }
}
