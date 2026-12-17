import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface RunnerConnectivity {
  connectivity: 'reachable' | 'unreachable' | 'authentication_failed' | 'invalid_configuration' | 'not_configured';
  checkedAt: string;
  latencyMs: number;
  gradeVerified: false;
}

/** Bounded, configuration-owned authentication probe. Never starts a grading job. */
@Injectable()
export class RunnerConnectivityService {
  private cached?: { until: number; result: RunnerConnectivity };
  private pending?: Promise<RunnerConnectivity>;
  constructor(private readonly config: ConfigService) {}

  async check(): Promise<RunnerConnectivity> {
    if (this.cached && this.cached.until > Date.now()) return this.cached.result;
    if (this.pending) return this.pending;
    this.pending = this.probe();
    try {
      const result = await this.pending;
      this.cached = { until: Date.now() + 10000, result };
      return result;
    } finally { this.pending = undefined; }
  }

  private async probe(): Promise<RunnerConnectivity> {
    const began = Date.now();
    const result = (connectivity: RunnerConnectivity['connectivity']): RunnerConnectivity => ({
      connectivity, checkedAt: new Date().toISOString(), latencyMs: Date.now() - began, gradeVerified: false,
    });
    const url = this.config.get<string>('GRADING_RUNNER_URL');
    const token = this.config.get<string>('GRADING_RUNNER_TOKEN');
    if (!url?.trim() || !token?.trim() || !this.config.get<string>('GRADING_RUNNER_SIGNING_KEY')?.trim()) return result('not_configured');
    let endpoint: URL;
    try {
      endpoint = new URL(url);
      const local = this.config.get('NODE_ENV') !== 'production' && ['localhost', '127.0.0.1'].includes(endpoint.hostname) && endpoint.protocol === 'http:';
      if ((!local && endpoint.protocol !== 'https:') || endpoint.username || endpoint.password || endpoint.hash || endpoint.search) return result('invalid_configuration');
    } catch { return result('invalid_configuration'); }
    const signal = AbortSignal.timeout(2000);
    const request = async (authenticated: boolean) => {
      const response = await fetch(endpoint, {
        method: 'POST', redirect: 'error', credentials: 'omit', signal,
        headers: { 'Content-Type': 'application/json', ...(authenticated ? { Authorization: `Bearer ${token}` } : {}) }, body: '{}',
      });
      await response.body?.cancel();
      return response.status;
    };
    try {
      if (await request(false) !== 401) return result('authentication_failed');
      const status = await request(true);
      if (status === 401 || status === 403) return result('authentication_failed');
      return result(status === 400 ? 'reachable' : 'unreachable');
    } catch { return result('unreachable'); }
  }
}
