import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { SPEECH_MEDIA_KIND, SpeechMediaBudgetGuard } from './speech-media-budget.guard';

function exchange(kind?: 'upload' | 'output') {
  const handler = () => undefined; if (kind) Reflect.defineMetadata(SPEECH_MEDIA_KIND, kind, handler);
  const req = Object.assign(new EventEmitter(), { aborted: false, destroy: jest.fn() });
  const res = Object.assign(new EventEmitter(), { writableEnded: false, destroyed: false, destroy: jest.fn() });
  const context = { getHandler: () => handler, switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }) } as unknown as ExecutionContext;
  return { context, req, res };
}
describe('Speech HTTP payload memory admission', () => {
  afterEach(() => { jest.useRealTimers(); });
  it('caps uploads before buffering and releases finish/close exactly once', () => {
    const guard = new SpeechMediaBudgetGuard(new Reflector(), new ConfigService({})), first = exchange('upload'), second = exchange('upload'), third = exchange('upload');
    expect(guard.canActivate(first.context)).toBe(true); expect(guard.canActivate(second.context)).toBe(true);
    expect(() => guard.canActivate(third.context)).toThrow(); expect(guard.snapshot()).toEqual({ upload: 2, output: 0 });
    first.res.emit('finish'); first.res.emit('close'); expect(guard.snapshot().upload).toBe(1);
    expect(guard.canActivate(third.context)).toBe(true); second.res.emit('close'); third.res.emit('close');
    expect(guard.snapshot()).toEqual({ upload: 0, output: 0 }); guard.onModuleDestroy();
  });
  it('counts outgoing audio independently and leaves health reads outside the payload budget', () => {
    const guard = new SpeechMediaBudgetGuard(new Reflector(), new ConfigService({ SPEECH_OUTPUT_HTTP_SLOTS: '1' }));
    const first = exchange('output'), next = exchange('output'), upload = exchange('upload');
    guard.canActivate(first.context); expect(() => guard.canActivate(next.context)).toThrow(); expect(guard.canActivate(upload.context)).toBe(true);
    expect(guard.canActivate(exchange().context)).toBe(true); expect(guard.snapshot()).toEqual({ upload: 1, output: 1 });
    guard.onModuleDestroy(); expect(first.req.destroy).toHaveBeenCalledTimes(1); expect(first.res.destroy).toHaveBeenCalledTimes(1);
    expect(guard.snapshot()).toEqual({ upload: 0, output: 0 });
  });
  it('bounds slow HTTP lifetime and removes owned listeners/timers on timeout', () => {
    jest.useFakeTimers(); const guard = new SpeechMediaBudgetGuard(new Reflector(), new ConfigService({ SPEECH_HTTP_TIMEOUT_MS: '1000' })), item = exchange('upload');
    guard.canActivate(item.context); jest.advanceTimersByTime(1000);
    expect(item.req.destroy).toHaveBeenCalledTimes(1); expect(item.res.destroy).toHaveBeenCalledTimes(1);
    expect(item.res.listenerCount('close')).toBe(0); expect(item.res.listenerCount('finish')).toBe(0);
    expect(guard.snapshot().upload).toBe(0); guard.onModuleDestroy();
  });
  it('refuses invalid limits, disconnected requests and new admission after shutdown', () => {
    for (const values of [{ SPEECH_UPLOAD_HTTP_SLOTS: '0' }, { SPEECH_OUTPUT_HTTP_SLOTS: '9' }, { SPEECH_HTTP_TIMEOUT_MS: 'Infinity' }])
      expect(() => new SpeechMediaBudgetGuard(new Reflector(), new ConfigService(values))).toThrow();
    const guard = new SpeechMediaBudgetGuard(new Reflector(), new ConfigService({})), item = exchange('upload'); item.req.aborted = true;
    expect(() => guard.canActivate(item.context)).toThrow(); guard.onModuleDestroy();
    expect(() => guard.canActivate(exchange('upload').context)).toThrow(); expect(guard.snapshot().upload).toBe(0);
  });
});
