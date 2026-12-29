import { VirtualSalaryService } from './virtual-salary.service';
import { KpiPeriod } from '../kpi/entities/kpi-period.entity';
import { KpiResult } from '../kpi/entities/kpi-result.entity';
import { KpiMetricResult } from '../kpi/entities/kpi-metric-result.entity';
import { VirtualSalaryLedger } from './entities/virtual-salary-ledger.entity';

describe('Virtual salary generation zero earning', () => {
  it('skips a calculated zero instead of violating the nonzero ledger CHECK', async () => {
    const insert = jest.fn();
    const em = { getRepository: jest.fn(() => ({ findOne: jest.fn(async () => null), find: jest.fn(async () => []) })), insert };
    const ds = {
      getRepository: (entity: unknown) => entity === KpiPeriod ? { findOne: async () => ({ status: 'finalized', code: 'P1', ruleVersion: 'kpi-v1' }) } : entity === KpiResult ? { find: async () => [{ id: 'r0', userId: 'u0', finalScore: 0, ruleVersion: 'kpi-v1' }] } : null,
      transaction: async (work: (manager: typeof em) => Promise<unknown>) => work(em),
    };
    const settings = { get: async (key: string) => key.endsWith('base_amount') ? '10000000' : 'VND_VIRTUAL' };
    const service = new VirtualSalaryService({} as never, settings as never, ds as never);
    await expect(service.generateForPeriod('p1', 'admin', {})).resolves.toEqual({ kpiPeriodId: 'p1', generated: 0, skipped: 1, unit: 'VND_VIRTUAL' });
    expect(insert).not.toHaveBeenCalledWith(VirtualSalaryLedger, expect.anything());
    expect(insert).not.toHaveBeenCalled();
  });
});

it('persists the configured salary components together and skips a second generation', async () => {
  const ledger: Array<{ amount: number; metadataJson: string }> = [];
  const em = {
    getRepository: (entity: unknown) => ({
      find: async () => [],
      findOne: async () => entity === KpiMetricResult
        ? { sourceJson: '{"bonusFactor":0.02,"penaltyFactor":0.005}' }
        : ledger[0] ?? null,
    }),
    insert: jest.fn(async (entity: unknown, row: { amount: number; metadataJson: string }) => {
      if (entity === VirtualSalaryLedger) ledger.push(row);
    }),
  };
  const db = {
    getRepository: (entity: unknown) => entity === KpiPeriod
      ? { findOne: async () => ({ status: 'finalized', code: 'P2', ruleVersion: 'kpi-v2' }) }
      : { find: async () => [{ id: 'r2', userId: 'u2', finalScore: 97.5, ruleVersion: 'kpi-v2' }] },
    transaction: async (work: (manager: typeof em) => Promise<unknown>) => work(em),
  };
  const settings = { get: async (key: string) => key.endsWith('base_amount') ? '1000000' : 'VND_VIRTUAL' };
  const service = new VirtualSalaryService({} as never, settings as never, db as never);
  await expect(service.generateForPeriod('p2','admin',{})).resolves.toMatchObject({ generated: 1 });
  await expect(service.generateForPeriod('p2','admin',{})).resolves.toMatchObject({ generated: 0, skipped: 1 });
  expect(ledger).toHaveLength(1);
  expect(ledger[0].amount).toBe(990000);
  expect(JSON.parse(ledger[0].metadataJson)).toMatchObject({
    baseAmount: 1000000, contributionFactor: 0.975, earning: 975000, performanceBonus: 20000, penalty: 5000,
  });
});

