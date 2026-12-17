import { BadRequestException } from '@nestjs/common';
import { cvMonitorAction } from './cv-monitor.policy';

export function cvPriorityCommand(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException('Invalid CV priority command.');
  const input = raw as Record<string, unknown>;
  if (Object.keys(input).some(key => !['requestId', 'version', 'revision', 'priority'].includes(key)) ||
    !Number.isSafeInteger(input.revision) || Number(input.revision) < 1 || Number(input.revision) > 2147483647 ||
    !Number.isSafeInteger(input.priority) || Number(input.priority) < -10 || Number(input.priority) > 10) {
    throw new BadRequestException('A current CV revision and priority from -10 to 10 are required.');
  }
  const { requestId, version } = cvMonitorAction({ requestId: input.requestId, version: input.version }, 'retry');
  return { requestId: requestId.toLowerCase(), version: version.toLowerCase(), revision: Number(input.revision), priority: Number(input.priority) };
}

// Preserve readiness bands and the existing waiting-AI rotation. Aging is scheduling
// policy, not a business score, SLA, inference reservation or estimated queue position.
const eligibleSince = "CASE WHEN lastCode='WAITING_FOR_AI' THEN updatedAt ELSE createdAt END";
const waitSeconds = `DATEDIFF_BIG(second,${eligibleSince},SYSUTCDATETIME())`;
export const CV_PRIORITY_ORDER = `CASE WHEN lastCode='WAITING_FOR_AI' THEN 1 ELSE 0 END,
  CONVERT(bigint,processingPriority)+CASE WHEN ${waitSeconds}>0 THEN ${waitSeconds}/300 ELSE 0 END DESC,
  ${eligibleSince},id`;
