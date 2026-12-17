import { CanActivate, ExecutionContext, HttpException, Inject, Injectable, OnModuleDestroy, SetMetadata } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { SpeechTransportError } from './speech-http';

export const SPEECH_MEDIA_KIND = 'interview:speech-http-payload-kind';
export const SpeechMediaKind = (kind: 'upload' | 'output') => SetMetadata(SPEECH_MEDIA_KIND, kind);

/** Request-lifetime memory admission, BEFORE Multer buffering and until binary output finishes/closes. */
@Injectable()
export class SpeechMediaBudgetGuard implements CanActivate, OnModuleDestroy {
  private readonly active = { upload: 0, output: 0 };
  private readonly limits: { upload: number; output: number };
  private readonly timeoutMs: number;
  private readonly disconnects = new Set<() => void>();
  private stopping = false;
  constructor(private readonly reflector: Reflector, @Inject(ConfigService) config: { get(key: string): unknown }) {
    const integer = (key: string, fallback: number, min: number, max: number) => {
      const value = Number(config.get(key) ?? fallback);
      if (!Number.isSafeInteger(value) || value < min || value > max) throw new SpeechTransportError('SPEECH_CONFIG_INVALID');
      return value;
    };
    this.limits = { upload: integer('SPEECH_UPLOAD_HTTP_SLOTS', 2, 1, 8), output: integer('SPEECH_OUTPUT_HTTP_SLOTS', 2, 1, 8) };
    this.timeoutMs = integer('SPEECH_HTTP_TIMEOUT_MS', 180000, 1000, 180000);
  }
  snapshot() { return { ...this.active }; }
  canActivate(context: ExecutionContext) {
    const kind = this.reflector.get<'upload' | 'output' | undefined>(SPEECH_MEDIA_KIND, context.getHandler());
    if (!kind) return true;
    const http = context.switchToHttp(), req = http.getRequest<Request>(), res = http.getResponse<Response>();
    if (this.stopping || req.aborted || res.destroyed || res.writableEnded)
      throw new HttpException({ code: 'SPEECH_CANCELLED', message: 'Yêu cầu giọng nói không còn hoạt động.' }, 409);
    if (this.active[kind] >= this.limits[kind]) throw new HttpException({ code: 'SPEECH_HTTP_BUSY',
      message: 'Kết nối âm thanh đang bận. Hãy thử lại sau hoặc tiếp tục bằng văn bản.' }, 503);
    this.active[kind]++;
    let released = false;
    const release = () => {
      if (released) return; released = true; this.active[kind]--; clearTimeout(timer);
      res.removeListener('finish', release); res.removeListener('close', release); this.disconnects.delete(disconnect);
    };
    const disconnect = () => { release(); req.destroy(); res.destroy(); };
    const timer = setTimeout(disconnect, this.timeoutMs); timer.unref();
    this.disconnects.add(disconnect); res.once('finish', release); res.once('close', release);
    return true;
  }
  onModuleDestroy() {
    this.stopping = true;
    for (const disconnect of [...this.disconnects]) disconnect();
  }
}
