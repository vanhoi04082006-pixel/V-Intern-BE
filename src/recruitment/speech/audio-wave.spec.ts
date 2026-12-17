import { inspectWave } from './audio-wave';

function wave(samples = 1600, rate = 16000, channels = 1) {
  const data = Buffer.alloc(44 + samples * channels * 2); data.write('RIFF'); data.writeUInt32LE(data.length - 8, 4); data.write('WAVE', 8);
  data.write('fmt ', 12); data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(channels, 22);
  data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * channels * 2, 28); data.writeUInt16LE(channels * 2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(data.length - 44, 40); data.writeInt16LE(100, 44); return data;
}
describe('Bounded speech WAV input and output', () => {
  it('measures actual PCM duration and format from bytes, without trusting filename or client timing', () => {
    expect(inspectWave(wave(), 'input')).toMatchObject({ channels: 1, sampleRate: 16000, bitsPerSample: 16, durationMs: 100, dataBytes: 3200 });
    expect(inspectWave(wave(2205, 22050), 'output').durationMs).toBe(100);
  });
  it('rejects compressed, wrong-rate and stereo microphone payloads before dispatch', () => {
    const compressed = wave(); compressed.writeUInt16LE(3, 20);
    for (const input of [compressed, wave(100, 48000), wave(100, 16000, 2)]) expect(() => inspectWave(input, 'input')).toThrow();
  });
  it('checks declared lengths, truncated chunks and byte alignment', () => {
    const size = wave(); size.writeUInt32LE(0xffffffff, 40);
    const byteRate = wave(); byteRate.writeUInt32LE(123, 28);
    for (const input of [Buffer.from('RIFF'), wave().subarray(0, 50), size, byteRate, Buffer.alloc(0)]) expect(() => inspectWave(input, 'input')).toThrow();
  });
  it('rejects duplicate or missing format/data chunks and excessive chunk counts', () => {
    const original = wave(), duplicate = Buffer.concat([original, original.subarray(12, 36)]); duplicate.writeUInt32LE(duplicate.length - 8, 4);
    const noData = wave(); noData.write('JUNK', 36);
    const emptyChunks = Buffer.alloc(8 * 70); for (let index = 0; index < 70; index++) emptyChunks.write('JUNK', index * 8);
    const flood = Buffer.concat([original, emptyChunks]); flood.writeUInt32LE(flood.length - 8, 4);
    for (const input of [duplicate, noData, flood]) expect(() => inspectWave(input, 'input')).toThrow();
  });
  it('bounds actual audio duration and total bytes without a model/runtime', () => {
    expect(() => inspectWave(wave(16000 * 181), 'input')).toThrow();
    expect(() => inspectWave(Buffer.alloc(19 * 1024 * 1024), 'output')).toThrow();
  });
  it('distinguishes an all-zero recording from evidence of spoken content', () => {
    const silence = wave(); silence.fill(0, 44);
    expect(inspectWave(silence, 'input').hasSignal).toBe(false);
    expect(inspectWave(wave(), 'input').hasSignal).toBe(true);
  });
});
