import { request as httpRequest, IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { ollamaNetwork, OllamaResolver } from '../../ai/transport/ollama-network';
import { AiEndpointDeniedError } from '../../ai/ai-errors';
import { SPEECH_INPUT_BYTES, SPEECH_OUTPUT_BYTES } from './audio-wave';

export type SpeechErrorCode = 'SPEECH_ENDPOINT_DENIED' | 'SPEECH_REQUEST_INVALID' | 'SPEECH_RESPONSE_INVALID' |
  'SPEECH_RESPONSE_TOO_LARGE' | 'SPEECH_RATE_LIMITED' | 'SPEECH_UNAVAILABLE' | 'SPEECH_TIMEOUT' | 'SPEECH_CANCELLED' |
  'SPEECH_DISABLED' | 'SPEECH_CONFIG_INVALID' | 'SPEECH_TRANSCRIPT_EMPTY' | 'SPEECH_AUDIO_INVALID' | 'SPEECH_AUDIO_SILENT';
export class SpeechTransportError extends Error {
  constructor(readonly code: SpeechErrorCode) { super(code); this.name = 'SpeechTransportError'; }
}
interface SpeechRequest {
  method: 'GET' | 'POST'; body?: Buffer; contentType?: string; token?: string;
  responseType: 'json' | 'wav'; timeoutMs: number; signal?: AbortSignal;
}
/** Shares the existing connection-time DNS/IP boundary. Routes are server-owned and redirects are never followed. */
export function createSpeechHttp(endpoint: string, routes: readonly string[], networks: unknown = [], resolver?: OllamaResolver) {
  const denied = () => new SpeechTransportError('SPEECH_ENDPOINT_DENIED');
  let boundary: ReturnType<typeof ollamaNetwork>;
  try {
    const url = new URL(endpoint), host = url.hostname.replace(/^\[|\]$/g, '');
    if (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '::1'].includes(host)) throw denied();
    if (!routes.length || routes.length > 4 || routes.some(route => !/^\/(?:inference|synthesize|info|health)?$/.test(route))) throw denied();
    boundary = ollamaNetwork(endpoint, networks, resolver);
  } catch { throw denied(); }
  const allowedRoutes = new Set(routes);
  return async (route: string, init: SpeechRequest): Promise<Buffer> => {
    if (!allowedRoutes.has(route) || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw denied();
    if (!['GET', 'POST'].includes(init.method) || (init.method === 'GET' && init.body !== undefined) ||
      (init.body !== undefined && (!Buffer.isBuffer(init.body) || init.body.length > SPEECH_INPUT_BYTES + 16384)) ||
      (init.contentType !== undefined && !/^[\x20-\x7e]{1,200}$/.test(init.contentType)) ||
      (init.token !== undefined && !/^[\x21-\x7e]{1,2048}$/.test(init.token)) ||
      !['json', 'wav'].includes(init.responseType) || !Number.isInteger(init.timeoutMs) || init.timeoutMs < 1 || init.timeoutMs > 120000)
      throw new SpeechTransportError('SPEECH_REQUEST_INVALID');
    if (init.signal?.aborted) throw new SpeechTransportError('SPEECH_CANCELLED');
    return new Promise<Buffer>((resolve, reject) => {
      let incoming: IncomingMessage | undefined, completed = false;
      const chunks: Buffer[] = [], limit = init.responseType === 'json' ? 65536 : SPEECH_OUTPUT_BYTES;
      const cleanup = () => { clearTimeout(timer); init.signal?.removeEventListener('abort', abort); };
      const finish = (error?: SpeechTransportError, result?: Buffer) => {
        if (completed) return; completed = true; cleanup();
        if (error) { request.destroy(); incoming?.destroy(); chunks.length = 0; reject(error); }
        else { chunks.length = 0; resolve(result ?? Buffer.alloc(0)); }
      };
      const abort = () => finish(new SpeechTransportError('SPEECH_CANCELLED'));
      const target = new URL(route, boundary.origin), send = target.protocol === 'https:' ? httpsRequest : httpRequest;
      const request = send(target, { method: init.method, agent: false, rejectUnauthorized: true,
        lookup: (hostname, options, callback) => {
          if (completed || init.signal?.aborted) { callback(new SpeechTransportError('SPEECH_CANCELLED'), ''); return; }
          boundary.lookup(hostname, options, (error, address, family) => {
            if (completed || init.signal?.aborted) callback(new SpeechTransportError('SPEECH_CANCELLED'), '');
            else callback(error, address, family);
          });
        }, headers: { 'Accept-Encoding': 'identity',
          ...(init.contentType ? { 'Content-Type': init.contentType } : {}),
          ...(init.body ? { 'Content-Length': String(init.body.length) } : {}),
          ...(init.token ? { Authorization: 'Bearer ' + init.token } : {}) } });
      request.once('error', error => finish(new SpeechTransportError(error instanceof AiEndpointDeniedError ? 'SPEECH_ENDPOINT_DENIED' : 'SPEECH_UNAVAILABLE')));
      request.once('response', response => {
        incoming = response;
        if (completed) { response.destroy(); return; }
        const status = response.statusCode ?? 502;
        if (status >= 300 && status < 400) { finish(denied()); return; }
        if (status === 429) { finish(new SpeechTransportError('SPEECH_RATE_LIMITED')); return; }
        if (status < 200 || status >= 300) { finish(new SpeechTransportError('SPEECH_UNAVAILABLE')); return; }
        const type = response.headers['content-type'] ?? '', length = response.headers['content-length'], encoding = response.headers['content-encoding'];
        const typeValid = init.responseType === 'json' ? /^application\/json(?:\s*;|$)/i.test(type) : /^audio\/(?:wav|x-wav)(?:\s*;|$)/i.test(type);
        if (!typeValid || encoding && encoding !== 'identity' || length !== undefined && (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)))) {
          finish(new SpeechTransportError('SPEECH_RESPONSE_INVALID')); return;
        }
        if (length !== undefined && Number(length) > limit) { finish(new SpeechTransportError('SPEECH_RESPONSE_TOO_LARGE')); return; }
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          if (completed) return; size += chunk.length;
          if (size > limit) finish(new SpeechTransportError('SPEECH_RESPONSE_TOO_LARGE')); else chunks.push(chunk);
        });
        response.once('end', () => {
          if (!size || length !== undefined && Number(length) !== size) finish(new SpeechTransportError('SPEECH_RESPONSE_INVALID'));
          else finish(undefined, Buffer.concat(chunks, size));
        });
        response.once('error', () => finish(new SpeechTransportError('SPEECH_UNAVAILABLE')));
        response.once('aborted', () => finish(new SpeechTransportError('SPEECH_UNAVAILABLE')));
      });
      const timer = setTimeout(() => finish(new SpeechTransportError('SPEECH_TIMEOUT')), init.timeoutMs);
      init.signal?.addEventListener('abort', abort, { once: true });
      if (init.signal?.aborted) abort(); else request.end(init.body);
    });
  };
}
