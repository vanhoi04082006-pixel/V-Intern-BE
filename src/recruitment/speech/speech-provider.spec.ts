import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { SpeechProvider } from './speech-provider';

function audio() {
  const bytes = Buffer.alloc(3244); bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(16000, 24);
  bytes.writeUInt32LE(32000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36);
  bytes.writeUInt32LE(3200, 40); bytes.writeInt16LE(100, 44); return bytes;
}
describe('Local speech adapters — protocol fixtures, no model/runtime', () => {
  let server: Server, origin: string, mode: string, calls: Array<{ path: string; body: Buffer; auth: string | undefined }>;
  beforeEach(async () => {
    mode = 'normal'; calls = [];
    server = createServer((req, res) => {
      const chunks: Buffer[] = []; req.on('data', chunk => chunks.push(chunk)); req.on('end', () => {
        const body = Buffer.concat(chunks); calls.push({ path: req.url ?? '', body, auth: req.headers.authorization });
        res.setHeader('Content-Type', 'application/json');
        if (mode === 'unavailable') { res.statusCode = 503; res.end('{}'); return; }
        if (mode === 'cut') { res.destroy(); return; }
        if (mode === 'malformed') { res.end('{bad'); return; }
        if (req.url === '/health') res.end('{"status":"ok"}');
        else if (req.url === '/info') res.end('{"name":"fixture-voice","language":"vi","num_speakers":1}');
        else if (req.url === '/inference') res.end(JSON.stringify({ text: mode === 'empty' ? '' : 'Tôi kiểm tra phiên bản trước khi cập nhật dữ liệu.' }));
        else if (req.url === '/synthesize') { res.setHeader('Content-Type', 'audio/wav'); res.end(mode === 'bad-wave' ? Buffer.from('not-wave') : audio()); }
        else { res.statusCode = 404; res.end('{}'); }
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  });
  afterEach(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const stt = () => new SpeechProvider('stt', { provider: 'whispercpp', endpoint: origin, configuredModel: 'fixture-only-label', token: 'fixture-token' });
  const tts = () => new SpeechProvider('tts', { provider: 'piper_http', endpoint: origin, voice: 'fixture-voice' });
  it('probes readiness without inference and keeps configured labels distinct from observed models', async () => {
    expect(await stt().probe()).toMatchObject({ configured: true, available: true, observedModel: null, configuredModel: 'fixture-only-label' });
    expect(await tts().probe()).toMatchObject({ available: true, observedModel: 'fixture-voice' });
    expect(calls.map(row => row.path)).toEqual(['/health', '/info']);
  });
  it('sends validated WAV multipart with language and no private rubric/prompt', async () => {
    const result = await stt().transcribe(audio(), 'vi');
    expect(result).toMatchObject({ text: 'Tôi kiểm tra phiên bản trước khi cập nhật dữ liệu.', provider: 'whispercpp', model: null, confidence: null, audioDurationMs: 100 });
    expect(calls).toHaveLength(1); expect(calls[0].auth).toBe('Bearer fixture-token');
    const body = calls[0].body.toString('latin1'); expect(body).toContain('filename="answer.wav"'); expect(body).toContain('name="language"');
    expect(body).not.toMatch(/name="(?:prompt|model|rubric|voice)"/);
  });
  it('validates synthesis media and sends only configured voice and question text', async () => {
    const result = await tts().synthesize('Bạn giải thích transaction như thế nào?');
    expect(result.audio.equals(audio())).toBe(true); expect(result).toMatchObject({ provider: 'piper_http', model: null, audioDurationMs: 100 });
    expect(JSON.parse(calls[0].body.toString())).toEqual({ text: 'Bạn giải thích transaction như thế nào?', voice: 'fixture-voice' });
    mode = 'bad-wave'; await expect(tts().synthesize('Câu hỏi tiếp theo?')).rejects.toMatchObject({ code: 'SPEECH_RESPONSE_INVALID' });
  });
  it.each(['malformed', 'empty', 'unavailable', 'cut'])('fails %s safely and recovers after endpoint recovery without fallback', async failure => {
    const adapter = stt(); mode = failure; await expect(adapter.transcribe(audio(), 'vi')).rejects.toHaveProperty('code');
    mode = 'normal'; await expect(adapter.transcribe(audio(), 'vi')).resolves.toHaveProperty('text');
    expect(calls.every(row => row.path === '/inference')).toBe(true);
  });
  it('rejects silence, invalid audio, language and excessive text before sending', async () => {
    const silent = audio(); silent.fill(0, 44);
    await expect(stt().transcribe(silent, 'vi')).rejects.toMatchObject({ code: 'SPEECH_AUDIO_SILENT' });
    await expect(stt().transcribe(Buffer.from('invalid'), 'vi')).rejects.toMatchObject({ code: 'SPEECH_AUDIO_INVALID' });
    await expect(stt().transcribe(audio(), 'private-path')).rejects.toMatchObject({ code: 'SPEECH_REQUEST_INVALID' });
    await expect(tts().synthesize('x'.repeat(2501))).rejects.toMatchObject({ code: 'SPEECH_REQUEST_INVALID' }); expect(calls).toHaveLength(0);
  });
  it('has an explicit disabled state and rejects incompatible or unsafe deployment configuration', async () => {
    const disabled = new SpeechProvider('stt', { provider: 'disabled' });
    expect(await disabled.probe()).toMatchObject({ configured: false, available: false });
    await expect(disabled.transcribe(audio(), 'vi')).rejects.toMatchObject({ code: 'SPEECH_DISABLED' });
    for (const options of [{ provider: 'piper_http', endpoint: origin }, { provider: 'whispercpp', endpoint: 'http://10.0.0.2' },
      { provider: 'whispercpp', endpoint: origin, timeoutMs: 0 }]) expect(() => new SpeechProvider('stt', options)).toThrow();
    expect(calls).toHaveLength(0);
  });
});
