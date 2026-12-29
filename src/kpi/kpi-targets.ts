import { z } from 'zod';
import type { KpiV1Outcome } from './kpi-formula';

export const KPI_TARGET_RULE = 'kpi-v2';
export const targetCodes = ['technical','soft_skills','english'] as const;
export type TargetCode = typeof targetCodes[number];
const target = z.object({
  weight: z.number().int().min(0).max(100),
  target: z.number().int().min(1).max(100),
}).strict();
export const kpiTargetPolicy = z.object({
  technical: target,
  soft_skills: target,
  english: target,
  bonusRate: z.number().int().min(0).max(100),
  penaltyRate: z.number().int().min(0).max(100),
}).strict().refine(policy => targetCodes.reduce((sum, code) => sum+policy[code].weight,0) === 100,
  'Tổng trọng số KPI phải bằng 100%.');
export type KpiTargetPolicy = z.infer<typeof kpiTargetPolicy>;
export type Measurement = { actual: number; assigned: number; unit: string };
export type Measurements = Record<TargetCode, Measurement>;
type Metric = Omit<KpiV1Outcome['components'][number], 'metricCode'> & {
  metricCode: TargetCode;
  evidence: Measurement & { target: number; achievement: number | null; completion: number | null };
};
export type KpiTargetOutcome = Omit<KpiV1Outcome,'components'> & {
  components: Metric[];
  bonusFactor: number;
  penaltyFactor: number;
  bonusRate: number;
  penaltyRate: number;
};

export function calculateKpiTargets(policy: KpiTargetPolicy, evidence: Measurements): KpiTargetOutcome {
  const availableWeightSum = targetCodes.reduce((sum, code) =>
    sum + (evidence[code].assigned > 0 ? policy[code].weight : 0), 0);
  const components = targetCodes.map((metricCode): Metric => {
    const { weight, target } = policy[metricCode];
    const measurement = evidence[metricCode];
    const completion = measurement.assigned > 0 ? 100*measurement.actual/measurement.assigned : null;
    const effectiveWeight = completion !== null && availableWeightSum > 0 ? 100*weight/availableWeightSum : null;
    const achievement = completion === null ? null : completion/target;
    return {
      metricCode, configuredWeight: weight, effectiveWeight, sourceValue: completion,
      weightedContribution: achievement === null || effectiveWeight === null ? null : effectiveWeight*Math.min(1,achievement),
      evidence: { ...measurement, target, completion, achievement },
    };
  });
  const score = components.reduce((sum, item) => sum+(item.weightedContribution ?? 0), 0);
  const deviation = (direction: number) => components.reduce((sum, item) =>
    sum+((item.effectiveWeight ?? 0)/100)*Math.max(0,direction*((item.evidence.achievement ?? 1)-1)),0);
  return {
    status: availableWeightSum > 0 ? 'calculated' : 'insufficient_data',
    finalScore: availableWeightSum > 0 ? Math.round((score+Number.EPSILON)*10)/10 : null,
    availableWeightSum, components,
    bonusFactor: deviation(1)*policy.bonusRate/100,
    penaltyFactor: deviation(-1)*policy.penaltyRate/100,
    bonusRate: policy.bonusRate,
    penaltyRate: policy.penaltyRate,
  };
}
