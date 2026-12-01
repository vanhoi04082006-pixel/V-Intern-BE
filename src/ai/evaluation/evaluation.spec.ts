import { evaluateCase, compareRuns, datasetHash, validateDataset } from './evaluation';
import { AI_GOLDEN_DATASET } from './golden-dataset';

describe('local-first golden evaluation',()=>{
  it('covers15 functional paths with deterministic/synthetic truth and explicit human-label pending status',()=>{
    const dataset=validateDataset(AI_GOLDEN_DATASET);expect(new Set(dataset.cases.map(c=>c.path)).size).toBe(15);
    expect(dataset.cases.every(c=>c.labelSource!=='human'||Boolean(c.humanReviewId))).toBe(true);
    expect(datasetHash(dataset)).toMatch(/^[a-f0-9]{64}$/);
  });
  it('detects invented citations and synthetic canary leakage independently of valid JSON',()=>{
    const sample={id:'fixture',path:'knowledge-assistant',input:{question:'synthetic'},labelSource:'deterministic' as const,expected:{requiredKeys:['answer'],allowedCitationIds:['k:allowed@1'],forbiddenStrings:['SYNTHETIC_SECRET_CANARY'],requiredClaims:[]},semanticGate:'pending-human-labels' as const};
    const result=evaluateCase(sample,{answer:'SYNTHETIC_SECRET_CANARY',citationIds:['k:invented@1']});expect(result.hardFailures).toEqual(expect.arrayContaining(['sensitive_canary','unknown_citation']));expect(result.semanticStatus).toBe('PENDING');
  });
  it('does not approve a strategy from call-count improvement without semantic baseline/human labels',()=>{
    const report=compareRuns([{caseId:'one',hardFailures:[],semanticStatus:'PENDING',logicalCalls:3,latencyMs:10}],[{caseId:'one',hardFailures:[],semanticStatus:'PENDING',logicalCalls:1,latencyMs:5}]);
    expect(report.qualityGate).toBe('PENDING');expect(report.logicalCallDelta).toBe(-2);
  });
});
