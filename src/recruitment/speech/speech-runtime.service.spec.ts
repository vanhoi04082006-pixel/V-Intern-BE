import { ConfigService } from '@nestjs/config';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { SpeechRuntimeService } from './speech-runtime.service';

describe('Speech runtime capability cache and shutdown', () => {
  let server: Server | undefined, runtime: SpeechRuntimeService | undefined;
  afterEach(async () => { runtime?.onModuleDestroy(); if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server?.close(() => resolve())); } jest.restoreAllMocks(); });
  it('starts disabled and returns explicit unavailable capabilities without inference', async () => {
    runtime = new SpeechRuntimeService(new ConfigService({}));
    expect(await runtime.status()).toMatchObject({ stt: { configured: false, available: false }, tts: { configured: false, available: false } });
    await expect(runtime.transcribe(Buffer.from('no-media'), 'vi')).rejects.toMatchObject({ code: 'SPEECH_DISABLED' });
  });
  it('coalesces simultaneous readiness checks and refreshes after the bounded cache interval', async () => {
    const paths: string[] = [];
    server = createServer((req, res) => { paths.push(req.url ?? ''); res.setHeader('Content-Type', 'application/json'); res.end(req.url === '/health' ? '{"status":"ok"}' : '{"name":"fixture-voice"}'); });
    await new Promise<void>(resolve => server?.listen(0, '127.0.0.1', resolve));
    const endpoint = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    runtime = new SpeechRuntimeService(new ConfigService({ SPEECH_STT_PROVIDER: 'whispercpp', SPEECH_STT_BASE_URL: endpoint,
      SPEECH_TTS_PROVIDER: 'piper_http', SPEECH_TTS_BASE_URL: endpoint }));
    let now = 1000; jest.spyOn(Date, 'now').mockImplementation(() => now);
    const results = await Promise.all(Array.from({ length: 8 }, () => runtime!.status()));
    expect(results.every(value => value.stt.available && value.tts.available)).toBe(true);
    expect(paths.sort()).toEqual(['/health', '/info']);
    now += 10001; await runtime.status(); expect(paths).toHaveLength(4);
    expect(paths.every(path => ['/health', '/info'].includes(path))).toBe(true);
  });
  it('cancels outstanding health checks on graceful shutdown without leaving requests behind', async () => {
    let signalReceived: () => void = () => undefined, received = 0;
    const hit = new Promise<void>(resolve => { signalReceived = resolve; });
    server = createServer(() => { if (++received === 2) signalReceived(); });
    await new Promise<void>(resolve => server?.listen(0, '127.0.0.1', resolve));
    const endpoint = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    runtime = new SpeechRuntimeService(new ConfigService({ SPEECH_STT_PROVIDER: 'whispercpp', SPEECH_STT_BASE_URL: endpoint,
      SPEECH_TTS_PROVIDER: 'piper_http', SPEECH_TTS_BASE_URL: endpoint }));
    const pending = runtime.status(), assertion = expect(pending).rejects.toMatchObject({ code: 'SPEECH_CANCELLED' });
    await hit; runtime.onModuleDestroy(); await assertion;
    await expect(runtime.status()).rejects.toMatchObject({ code: 'SPEECH_CANCELLED' });
  });
});
