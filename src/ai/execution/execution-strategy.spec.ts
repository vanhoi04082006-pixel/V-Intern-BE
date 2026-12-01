import { ConfigService } from '@nestjs/config';
import { ExecutionStrategyPolicy, earliestFeasibleSlot } from './execution-strategy';

describe('server execution strategy and deterministic slot candidate',()=>{
  it('keeps structured candidates disabled without independently approved feature gates',()=>{
    const policy=new ExecutionStrategyPolicy(new ConfigService({AI_STRUCTURED_CANDIDATES:'cv-analysis,recommendation'}));
    expect(policy.forFeature('cv-analysis')).toBe('agentic');expect(policy.forFeature('ai-mentor')).toBe('agentic');
  });
  it('permits only fixed backend registered candidates with explicit quality approval',()=>{
    const policy=new ExecutionStrategyPolicy(new ConfigService({AI_STRUCTURED_CANDIDATES:'cv-analysis',AI_STRATEGY_APPROVALS_JSON:JSON.stringify({'cv-analysis':{datasetVersion:'synthetic-reviewed-v1',approvalId:'owner-reviewed-v1'}})}));
    expect(policy.forFeature('cv-analysis')).toBe('structured');expect(policy.forFeature('agent.knowledge-assistant')).toBe('agentic');
  });
  it('selects earliest feasible UTC instant with stable tie-break and never invents unavailable capacity',()=>{
    const slots=[{id:'b',startsAt:new Date('2026-12-01T08:00:00Z'),endsAt:new Date('2026-12-01T09:00:00Z')},{id:'a',startsAt:new Date('2026-12-01T15:00:00+07:00'),endsAt:new Date('2026-12-01T16:00:00+07:00')},{id:'past',startsAt:new Date('2026-11-29'),endsAt:new Date('2026-11-30')}];
    expect(earliestFeasibleSlot(slots,new Date('2026-11-30T08:00:00Z'))?.id).toBe('a');
    expect(earliestFeasibleSlot([],new Date())).toBeNull();
  });
});
