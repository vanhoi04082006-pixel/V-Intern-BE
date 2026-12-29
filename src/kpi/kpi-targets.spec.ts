import { calculateKpiTargets, kpiTargetPolicy } from './kpi-targets';

const policy = {
  technical: { weight: 50, target: 90 },
  soft_skills: { weight: 30, target: 80 },
  english: { weight: 20, target: 80 },
  bonusRate: 10,
  penaltyRate: 5,
};
const evidence = {
  technical: { actual: 9, assigned: 10, unit: 'việc' },
  soft_skills: { actual: 4, assigned: 5, unit: 'điểm' },
  english: { actual: 7, assigned: 10, unit: 'điểm' },
};

it('matches the agreed example and calculates a penalty separately from the score', () => {
  expect(calculateKpiTargets(policy,evidence)).toMatchObject({ finalScore: 97.5, bonusFactor: 0 });
  expect(calculateKpiTargets(policy,evidence).penaltyFactor).toBeCloseTo(0.00125);
});

it('caps the score at the target, records excess for the bonus and redistributes absent items', () => {
  const result = calculateKpiTargets(policy,{
    technical: { ...evidence.technical, actual: 10 },
    soft_skills: { ...evidence.soft_skills, assigned: 0, actual: 0 },
    english: { ...evidence.english, actual: 8 },
  });
  expect(result.finalScore).toBe(100);
  expect(result.availableWeightSum).toBe(70);
  expect(result.components[1].effectiveWeight).toBeNull();
  expect(result.bonusFactor).toBeCloseTo(0.0079365);
});

it('rejects an invalid weight total and a zero target', () => {
  expect(kpiTargetPolicy.safeParse({ ...policy, english: { weight: 21, target:80 } }).success).toBe(false);
  expect(kpiTargetPolicy.safeParse({ ...policy, english: { weight: 20, target:0 } }).success).toBe(false);
});
