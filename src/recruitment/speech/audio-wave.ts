export const SPEECH_INPUT_BYTES = 6 * 1024 * 1024;
export const SPEECH_OUTPUT_BYTES = 18 * 1024 * 1024;
export const SPEECH_AUDIO_MAX_MS = 180000;

export interface WaveInfo {
  channels: number; sampleRate: number; bitsPerSample: 16;
  durationMs: number; dataBytes: number; dataOffset: number; hasSignal: boolean;
}
/** PCM inspection only. Nonzero samples are an audio signal, not proof of speech or identity. */
export function inspectWave(bytes: Buffer, direction: 'input' | 'output'): WaveInfo {
  const invalid = (): never => { throw new Error('SPEECH_AUDIO_INVALID'); };
  if (!Buffer.isBuffer(bytes) || bytes.length < 44 || bytes.length > (direction === 'input' ? SPEECH_INPUT_BYTES : SPEECH_OUTPUT_BYTES)) invalid();
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE' || bytes.readUInt32LE(4) !== bytes.length - 8) invalid();
  let offset = 12, chunks = 0, format: { channels: number; rate: number; align: number } | null = null;
  let dataOffset = -1, dataBytes = 0;
  while (offset < bytes.length) {
    if (++chunks > 64 || bytes.length - offset < 8) invalid();
    const kind = bytes.toString('ascii', offset, offset + 4), size = bytes.readUInt32LE(offset + 4), start = offset + 8;
    const end = start + size, paddedEnd = end + size % 2;
    if (end > bytes.length || paddedEnd > bytes.length) invalid();
    if (kind === 'fmt ') {
      if (format || (size !== 16 && size !== 18) || dataOffset >= 0) invalid();
      const codec = bytes.readUInt16LE(start), channels = bytes.readUInt16LE(start + 2), rate = bytes.readUInt32LE(start + 4);
      const byteRate = bytes.readUInt32LE(start + 8), align = bytes.readUInt16LE(start + 12), bits = bytes.readUInt16LE(start + 14);
      if (codec !== 1 || channels !== 1 || bits !== 16 || align !== channels * 2 || byteRate !== rate * align ||
        (size === 18 && bytes.readUInt16LE(start + 16) !== 0) ||
        !(direction === 'input' ? [16000] : [16000, 22050, 24000, 32000, 44100, 48000]).includes(rate)) invalid();
      format = { channels, rate, align };
    } else if (kind === 'data') {
      if (!format || dataOffset >= 0 || !size || size % format.align) invalid();
      dataOffset = start; dataBytes = size;
    }
    offset = paddedEnd;
  }
  if (!format || dataOffset < 0 || !dataBytes) invalid();
  const pcm = format as { channels: number; rate: number; align: number }, durationMs = dataBytes / pcm.align / pcm.rate * 1000;
  if (!Number.isFinite(durationMs) || durationMs < 40 || durationMs > SPEECH_AUDIO_MAX_MS) invalid();
  let hasSignal = false;
  for (let index = dataOffset; index < dataOffset + dataBytes; index += 2) if (bytes.readInt16LE(index) !== 0) { hasSignal = true; break; }
  return { channels: pcm.channels, sampleRate: pcm.rate, bitsPerSample: 16, durationMs, dataBytes, dataOffset, hasSignal };
}
