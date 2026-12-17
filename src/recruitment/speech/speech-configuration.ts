import { SpeechProviderOptions } from './speech-provider';
import { SpeechTransportError } from './speech-http';

/** Server-only options. Never serialize this object into API responses: it contains credentials. */
export function speechOptions(config: { get(key: string): unknown }, role: 'stt' | 'tts'): SpeechProviderOptions {
  const invalid = (): never => { throw new SpeechTransportError('SPEECH_CONFIG_INVALID'); };
  const optional = (key: string) => {
    const value: unknown = config.get(key);
    if (value === undefined || value === '') return undefined;
    if (typeof value !== 'string' || value.length > 8192) invalid();
    return value as string;
  };
  const prefix = role === 'stt' ? 'SPEECH_STT_' : 'SPEECH_TTS_', rawProvider: unknown = config.get(prefix + 'PROVIDER');
  const provider = rawProvider === undefined ? 'disabled' : rawProvider;
  if (typeof provider !== 'string' || !['disabled', role === 'stt' ? 'whispercpp' : 'piper_http'].includes(provider)) invalid();
  const rawTimeout = optional('SPEECH_REQUEST_TIMEOUT_MS') ?? '30000';
  if (!/^[1-9]\d{3,5}$/.test(rawTimeout) || Number(rawTimeout) < 1000 || Number(rawTimeout) > 120000) invalid();
  let networks: unknown;
  try { networks = JSON.parse(optional('SPEECH_ALLOWED_NETWORKS_JSON') ?? '[]') as unknown; } catch { invalid(); }
  if (!Array.isArray(networks) || networks.length > 32 || networks.some(value => typeof value !== 'string' || value.length > 64)) invalid();
  return { provider: provider as string, endpoint: optional(prefix + 'BASE_URL'), token: optional(prefix + 'AUTH_TOKEN'),
    timeoutMs: Number(rawTimeout), networks, ...(role === 'stt' ? { configuredModel: optional(prefix + 'MODEL_LABEL') } : { voice: optional(prefix + 'VOICE') }) };
}
