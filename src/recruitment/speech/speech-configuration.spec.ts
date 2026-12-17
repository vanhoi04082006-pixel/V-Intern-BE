import { ConfigService } from '@nestjs/config';
import { speechOptions } from './speech-configuration';
import { SpeechProvider } from './speech-provider';

describe('Central speech deployment configuration', () => {
  it('defaults to disabled without selecting or modifying the application AI provider', () => {
    const config = new ConfigService({ AI_PROVIDER: 'existing-provider' });
    expect(speechOptions(config, 'stt')).toMatchObject({ provider: 'disabled', timeoutMs: 30000, networks: [] });
    expect(speechOptions(config, 'tts')).toMatchObject({ provider: 'disabled' });
    expect(config.get('AI_PROVIDER')).toBe('existing-provider');
  });
  it('loads separate endpoint/auth/model labels and a shared deployment network boundary', () => {
    const config = new ConfigService({ SPEECH_STT_PROVIDER: 'whispercpp', SPEECH_STT_BASE_URL: 'http://127.0.0.1:8081', SPEECH_STT_AUTH_TOKEN: 'private-fixture',
      SPEECH_STT_MODEL_LABEL: 'configured-only', SPEECH_TTS_PROVIDER: 'piper_http', SPEECH_TTS_BASE_URL: 'http://127.0.0.1:5000', SPEECH_TTS_VOICE: 'vi_fixture',
      SPEECH_ALLOWED_NETWORKS_JSON: '["10.20.30.0/24"]', SPEECH_REQUEST_TIMEOUT_MS: '45000' });
    expect(speechOptions(config, 'stt')).toMatchObject({ provider: 'whispercpp', token: 'private-fixture', configuredModel: 'configured-only', timeoutMs: 45000, networks: ['10.20.30.0/24'] });
    expect(speechOptions(config, 'tts')).toMatchObject({ provider: 'piper_http', voice: 'vi_fixture', endpoint: 'http://127.0.0.1:5000' });
  });
  it.each(['mock', 'cloud', 'piper_http', ''])('rejects unsupported STT provider %s with no fallback', provider => {
    expect(() => speechOptions(new ConfigService({ SPEECH_STT_PROVIDER: provider }), 'stt')).toThrow();
  });
  it('rejects malformed networks, unsafe timeouts and non-string settings', () => {
    for (const values of [{ SPEECH_ALLOWED_NETWORKS_JSON: '{}' }, { SPEECH_ALLOWED_NETWORKS_JSON: '{bad' }, { SPEECH_ALLOWED_NETWORKS_JSON: '[1]' },
      { SPEECH_REQUEST_TIMEOUT_MS: 'Infinity' }, { SPEECH_REQUEST_TIMEOUT_MS: '0' }, { SPEECH_REQUEST_TIMEOUT_MS: '120001' }, { SPEECH_STT_PROVIDER: true }])
      expect(() => speechOptions(new ConfigService(values), 'stt')).toThrow();
  });
  it('validates enabled configuration without making an HTTP call or exposing the secret in an error', () => {
    try {
      new SpeechProvider('stt', speechOptions(new ConfigService({ SPEECH_STT_PROVIDER: 'whispercpp', SPEECH_STT_BASE_URL: 'https://private-fixture:secret@127.0.0.1', SPEECH_STT_AUTH_TOKEN: 'private-token' }), 'stt'));
      throw Error('Expected configuration refusal');
    } catch (error) { expect(error).toMatchObject({ code: 'SPEECH_ENDPOINT_DENIED' }); expect(String(error)).not.toMatch(/private-fixture|private-token|secret/); }
  });
});
