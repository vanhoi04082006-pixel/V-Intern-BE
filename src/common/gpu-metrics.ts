import { execFile } from 'node:child_process';
import { basename, isAbsolute } from 'node:path';

const MIB = 1048576;
export interface GpuDeviceSample {
  index: number;
  gpuPercent: number | null;
  vramUsedBytes: number | null;
  vramTotalBytes: number | null;
}
export interface GpuSample {
  gpuPercent: number | null;
  vramUsedBytes: number | null;
  vramTotalBytes: number | null;
  devices: GpuDeviceSample[];
}
export interface GpuMetrics extends GpuSample {
  status: 'available' | 'not_configured' | 'unavailable';
  source: 'nvidia-smi' | null;
  sampledAt: string | null;
  errorCode: 'INVALID_CONFIGURATION' | 'SOURCE_UNAVAILABLE' | 'INVALID_SAMPLE' | null;
}

/** nvidia-smi CSV: device index, utilization.gpu percent, memory.used/total MiB. */
export function parseGpuSample(raw: string): GpuSample {
  if (Buffer.byteLength(raw) > 16384 || !raw.trim()) throw Error('INVALID_SAMPLE');
  const rows = raw.trim().split(/\r?\n/);
  if (rows.length > 16) throw Error('INVALID_SAMPLE');
  const seen = new Set<number>();
  const value = (rawValue: string, memory: boolean): number | null => {
    if (['N/A', '[N/A]', '[Not Supported]'].includes(rawValue)) return null;
    if (!/^\d+(?:\.\d+)?$/.test(rawValue)) throw Error('INVALID_SAMPLE');
    const result = Number(rawValue);
    if (!Number.isFinite(result) || (memory ? !Number.isSafeInteger(result) || result > Number.MAX_SAFE_INTEGER / MIB / 16 : result > 100)) throw Error('INVALID_SAMPLE');
    return memory ? result * MIB : result;
  };
  const devices = rows.map(row => {
    const cells = row.split(',').map(cell => cell.trim());
    if (cells.length !== 4 || !/^\d+$/.test(cells[0])) throw Error('INVALID_SAMPLE');
    const index = Number(cells[0]);
    if (!Number.isSafeInteger(index) || index > 63 || seen.has(index)) throw Error('INVALID_SAMPLE');
    seen.add(index);
    const gpuPercent = value(cells[1], false), vramUsedBytes = value(cells[2], true), vramTotalBytes = value(cells[3], true);
    if (vramUsedBytes !== null && vramTotalBytes !== null && vramUsedBytes > vramTotalBytes) throw Error('INVALID_SAMPLE');
    return { index, gpuPercent, vramUsedBytes, vramTotalBytes };
  });
  const sum = (key: 'gpuPercent' | 'vramUsedBytes' | 'vramTotalBytes') => devices.every(device => device[key] !== null) ? devices.reduce((total, device) => total + (device[key] as number), 0) : null;
  const utilization = sum('gpuPercent');
  return { devices, gpuPercent: utilization === null ? null : utilization / devices.length, vramUsedBytes: sum('vramUsedBytes'), vramTotalBytes: sum('vramTotalBytes') };
}

// Fixed arguments, no shell, no inherited terminal, bounded process lifetime/output.
// The executable is an administrator-controlled installed prerequisite, never downloaded here.
let nvidiaSmiActive = false;
export function runNvidiaSmi(executable: string): Promise<string> {
  if (nvidiaSmiActive) return Promise.reject(Error('GPU_SOURCE_BUSY'));
  nvidiaSmiActive = true;
  return new Promise((resolve, reject) => {
    // execFile timeout sends a kill; its callback may still wait for a stuck driver.
    // Bound the API wait separately, retaining the slot until actual close/reap.
    const deadline = setTimeout(() => reject(Error('GPU_SOURCE_DEADLINE')), 1250);
    try {
      execFile(executable,
        ['--query-gpu=index,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'],
        { encoding: 'utf8', timeout: 1000, maxBuffer: 16384, windowsHide: true, shell: false, killSignal: 'SIGKILL' },
        (error, stdout) => { clearTimeout(deadline); nvidiaSmiActive = false; if (error) reject(error); else resolve(stdout); });
    } catch (error) { clearTimeout(deadline); nvidiaSmiActive = false; reject(error); }
  });
}

export class GpuMetricsReader {
  private cache?: { key: string; expiresAt: number; result: Promise<GpuMetrics> };
  constructor(private readonly run: (executable: string) => Promise<string> = runNvidiaSmi, private readonly clock = () => performance.now()) {}

  sample(provider?: string, executable?: string): Promise<GpuMetrics> {
    if (!provider || provider === 'disabled') return Promise.resolve(this.unknown('not_configured', null));
    if (provider !== 'nvidia-smi' || !executable || !isAbsolute(executable) || !['nvidia-smi', 'nvidia-smi.exe'].includes(basename(executable).toLowerCase()) || /[\0\r\n]/.test(executable)) {
      return Promise.resolve(this.unknown('unavailable', 'INVALID_CONFIGURATION'));
    }
    const key = provider + '\0' + executable, now = this.clock();
    if (this.cache?.key === key && now < this.cache.expiresAt) return this.cache.result;
    const entry = { key, expiresAt: Number.POSITIVE_INFINITY, result: this.measure(executable) };
    this.cache = entry;
    void entry.result.then(() => { entry.expiresAt = this.clock() + 5000; });
    return entry.result;
  }

  private async measure(executable: string): Promise<GpuMetrics> {
    let output: string;
    try { output = await this.run(executable); }
    catch { return this.unknown('unavailable', 'SOURCE_UNAVAILABLE'); }
    try { return { ...parseGpuSample(output), status: 'available', source: 'nvidia-smi', sampledAt: new Date().toISOString(), errorCode: null }; }
    catch { return this.unknown('unavailable', 'INVALID_SAMPLE'); }
  }

  private unknown(status: 'not_configured' | 'unavailable', errorCode: GpuMetrics['errorCode']): GpuMetrics {
    return { status, source: status === 'not_configured' ? null : 'nvidia-smi', sampledAt: null, errorCode, devices: [], gpuPercent: null, vramUsedBytes: null, vramTotalBytes: null };
  }
}

export const hostGpuMetrics = new GpuMetricsReader();
