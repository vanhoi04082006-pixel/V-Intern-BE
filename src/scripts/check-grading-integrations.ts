import { ConfigService } from '@nestjs/config';
import { parseSealedSuitesText } from '../admin/admin-contracts';
import { RunnerConnectivityService } from '../admin/runner-connectivity.service';

function httpsEndpoint(value: string | undefined, suffix?: string): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
      && (!suffix || url.pathname.endsWith(suffix));
  } catch {
    return false;
  }
}

async function main() {
  const probe = process.argv[2] === '--probe-runner';
  if (process.argv.length !== (probe ? 3 : 2)) throw new Error('INVALID_ARGUMENTS');

  const env = process.env;
  const issues: string[] = [];
  if (!httpsEndpoint(env.GITHUB_WEBHOOK_URL, '/api/v1/github/webhook')) issues.push('GITHUB_WEBHOOK_URL');
  if ((env.GITHUB_WEBHOOK_SECRET?.trim().length ?? 0) < 32) issues.push('GITHUB_WEBHOOK_SECRET');
  if (!httpsEndpoint(env.GRADING_RUNNER_URL)) issues.push('GRADING_RUNNER_URL');
  if ((env.GRADING_RUNNER_TOKEN?.trim().length ?? 0) < 32) issues.push('GRADING_RUNNER_TOKEN');
  if ((env.GRADING_RUNNER_SIGNING_KEY?.trim().length ?? 0) < 32
    || env.GRADING_RUNNER_SIGNING_KEY === env.GRADING_RUNNER_TOKEN) issues.push('GRADING_RUNNER_SIGNING_KEY');

  const suites = parseSealedSuitesText(env.GRADING_SUITES_JSON);
  if (!suites.valid || !suites.contracts.length) issues.push('GRADING_SUITES_JSON');
  const runner = !issues.length && probe
    ? (await new RunnerConnectivityService(new ConfigService()).check()).connectivity
    : 'not_checked';
  const ok = !issues.length && (!probe || runner === 'reachable');
  process.stdout.write(`${JSON.stringify({ ok, issues, runner, sealedSuites: suites.contracts.length, webhookDeliveryVerified: false, gradingVerified: false })}\n`);
  if (!ok) process.exitCode = 1;
}

void main().catch(() => {
  console.error('GRADING_INTEGRATIONS_CHECK_FAILED');
  process.exitCode = 1;
});
