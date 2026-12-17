import { createServer, Server, RequestListener } from 'node:http';
import { AddressInfo } from 'node:net';
import { createSpeechHttp } from './speech-http';

describe('Speech transport with local protocol fixtures only', () => {
  let server: Server;
  const listen = async (handler: RequestListener) => {
    server = createServer(handler); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  };
  afterEach(async () => { if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } });
  it('sends only an allowed exact-origin route and bounds the actual response stream', async () => {
    let count = 0;
    const origin = await listen((_req, res) => { count++; res.setHeader('Content-Type', 'application/json'); res.end('{"text":"synthetic"}'); });
    const http = createSpeechHttp(origin, ['/inference']);
    const result = await http('/inference', { method: 'POST', body: Buffer.from('fixture'), contentType: 'audio/wav', responseType: 'json', timeoutMs: 1000 });
    expect(result.toString()).toBe('{"text":"synthetic"}');
    for (const route of ['/load', 'http://127.0.0.1:1/inference', '/inference?download=x', '//other/inference']) {
      await expect(http(route, { method: 'GET', responseType: 'json', timeoutMs: 1000 })).rejects.toMatchObject({ code: 'SPEECH_ENDPOINT_DENIED' });
    }
    expect(count).toBe(1);
  });
  it('rejects redirects without contacting their target', async () => {
    let count = 0;
    const origin = await listen((_req, res) => { count++; res.writeHead(302, { Location: '/download' }); res.end(); });
    await expect(createSpeechHttp(origin, ['/inference'])('/inference', { method: 'POST', responseType: 'json', timeoutMs: 1000 }))
      .rejects.toMatchObject({ code: 'SPEECH_ENDPOINT_DENIED' });
    expect(count).toBe(1);
  });
  it('does not retain or expose provider error bodies, auth tokens or private payloads', async () => {
    const origin = await listen((_req, res) => { res.writeHead(429); res.end('PRIVATE_PROVIDER_BODY secret-token PRIVATE_TRANSCRIPT'); });
    try { await createSpeechHttp(origin, ['/inference'])('/inference', { method: 'POST', token: 'secret-token', body: Buffer.from('PRIVATE_TRANSCRIPT'), responseType: 'json', timeoutMs: 1000 }); throw Error('Expected failure'); }
    catch (error) { expect(error).toMatchObject({ code: 'SPEECH_RATE_LIMITED' }); expect(String(error)).not.toMatch(/secret-token|PRIVATE_PROVIDER_BODY|PRIVATE_TRANSCRIPT/); }
  });
  it('rejects incorrect media type and oversized chunked response bytes', async () => {
    let wrongType = true;
    const origin = await listen((_req, res) => { res.setHeader('Content-Type', wrongType ? 'text/html' : 'application/json'); res.write('x'.repeat(32768)); res.end('x'.repeat(32769)); });
    const http = createSpeechHttp(origin, ['/inference']);
    await expect(http('/inference', { method: 'POST', responseType: 'json', timeoutMs: 1000 })).rejects.toMatchObject({ code: 'SPEECH_RESPONSE_INVALID' });
    wrongType = false;
    await expect(http('/inference', { method: 'POST', responseType: 'json', timeoutMs: 1000 })).rejects.toMatchObject({ code: 'SPEECH_RESPONSE_TOO_LARGE' });
  });
  it('cancels an in-flight request and applies a bounded timeout without inference', async () => {
    let received: () => void = () => undefined;
    const hit = new Promise<void>(resolve => { received = resolve; });
    const origin = await listen(() => { received(); });
    const http = createSpeechHttp(origin, ['/inference']), controller = new AbortController();
    const result = http('/inference', { method: 'POST', responseType: 'json', timeoutMs: 1000, signal: controller.signal });
    const assertion = expect(result).rejects.toMatchObject({ code: 'SPEECH_CANCELLED' }); await hit; controller.abort(); await assertion;
    await expect(http('/inference', { method: 'POST', responseType: 'json', timeoutMs: 30 })).rejects.toMatchObject({ code: 'SPEECH_TIMEOUT' });
  });
  it('rejects remote plaintext, metadata addresses and URL credentials before sending', () => {
    for (const endpoint of ['http://10.0.0.2:8080', 'http://169.254.169.254', 'http://user:secret@127.0.0.1:8080', 'http://127.0.0.1:8080/path'])
      expect(() => createSpeechHttp(endpoint, ['/inference'])).toThrow();
  });
  it('rejects oversized uploads and TLS bypass configuration before dispatch', async () => {
    let count = 0;
    const origin = await listen((_req, res) => { count++; res.end(); }), http = createSpeechHttp(origin, ['/inference']);
    await expect(http('/inference', { method: 'POST', body: Buffer.alloc(7 * 1024 * 1024), responseType: 'json', timeoutMs: 1000 })).rejects.toMatchObject({ code: 'SPEECH_REQUEST_INVALID' });
    const original = process.env.NODE_TLS_REJECT_UNAUTHORIZED; process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    try { await expect(http('/inference', { method: 'POST', responseType: 'json', timeoutMs: 1000 })).rejects.toMatchObject({ code: 'SPEECH_ENDPOINT_DENIED' }); }
    finally { if (original === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; else process.env.NODE_TLS_REJECT_UNAUTHORIZED = original; }
    expect(count).toBe(0);
  });
  it('pins the validated route allowlist even if its caller later mutates the array', async () => {
    let count = 0;
    const origin = await listen((_req, res) => { count++; res.setHeader('Content-Type', 'application/json'); res.end('{}'); });
    const routes = ['/inference'], http = createSpeechHttp(origin, routes); routes.push('/download');
    await expect(http('/download', { method: 'POST', responseType: 'json', timeoutMs: 1000 })).rejects.toMatchObject({ code: 'SPEECH_ENDPOINT_DENIED' });
    expect(count).toBe(0);
  });
  it('rejects a forbidden resolved destination at connection time without exposing the DNS/provider error', async () => {
    const http = createSpeechHttp('https://speech.fixture.invalid', ['/inference'], ['10.20.30.0/24'], async () => [{ address: '169.254.169.254', family: 4 }]);
    await expect(http('/inference', { method: 'POST', responseType: 'json', timeoutMs: 1000 })).rejects.toMatchObject({ code: 'SPEECH_ENDPOINT_DENIED' });
  });
});
