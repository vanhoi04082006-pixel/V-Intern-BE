import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { GpuMetricsReader, parseGpuSample, runNvidiaSmi } from './gpu-metrics';
jest.mock('node:child_process', () => ({ execFile: jest.fn() }));

it('uses fixed query arguments and bounded execFile without a shell or visible window', async () => {
  (execFile as unknown as jest.Mock).mockImplementation((_file, _args, _options, callback) => callback(null, '0, 20, 1, 8', ''));
  const executable = resolve('fixture/nvidia-smi.exe');
  expect(await runNvidiaSmi(executable)).toBe('0, 20, 1, 8');
  expect(execFile).toHaveBeenLastCalledWith(executable,
    ['--query-gpu=index,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'],
    { encoding: 'utf8', timeout: 1000, maxBuffer: 16384, windowsHide: true, shell: false, killSignal: 'SIGKILL' }, expect.any(Function));
});

it('keeps unsupported readings unknown while preserving measured zeros', () => {
  expect(parseGpuSample('0, N/A, 0, 8')).toMatchObject({ gpuPercent: null, vramUsedBytes: 0, vramTotalBytes: 8388608 });
  expect(() => parseGpuSample('0, 150, 1, 8')).toThrow();
});

it('does not launch a process until configured and coalesces simultaneous polling', async () => {
  const run = jest.fn().mockResolvedValue('0, 20, 1, 8'), reader = new GpuMetricsReader(run);
  expect(await reader.sample()).toMatchObject({ status: 'not_configured', gpuPercent: null });
  expect(run).not.toHaveBeenCalled();
  const executable = resolve('fixture/nvidia-smi.exe');
  const [a, b] = await Promise.all([reader.sample('nvidia-smi', executable), reader.sample('nvidia-smi', executable)]);
  expect(a).toEqual(b); expect(run).toHaveBeenCalledTimes(1);
});
