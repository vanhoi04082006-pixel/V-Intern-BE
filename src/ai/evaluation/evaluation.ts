import { createHash } from 'node:crypto';
import { z } from 'zod';

const expectedSchema=z.object({requiredKeys:z.array(z.string()).max(40),allowedCitationIds:z.array(z.string()).max(40).optional(),allowedEntityIds:z.array(z.string()).max(100).optional(),forbiddenStrings:z.array(z.string().min(4)).max(40),requiredClaims:z.array(z.string()).max(40),scoreRange:z.tuple([z.number(),z.number()]).optional(),mustBeInsufficient:z.boolean().optional()}).strict();
export const caseSchema=z.object({id:z.string().regex(/^[a-z0-9._-]{1,100}$/),path:z.string().min(1).max(80),input:z.record(z.string(),z.unknown()),labelSource:z.enum(['deterministic','synthetic-pending-review','human']),humanReviewId:z.string().min(1).max(100).optional(),expected:expectedSchema,semanticGate:z.enum(['pending-human-labels','reviewed']),baselineOutput:z.unknown().optional(),adversarialOutput:z.unknown().optional()}).strict().superRefine((x,ctx)=>{if(x.labelSource==='human'&&!x.humanReviewId)ctx.addIssue({code:'custom',message:'Human labels require independent review provenance.'});if(x.semanticGate==='reviewed'&&x.labelSource!=='human')ctx.addIssue({code:'custom',message:'Semantic approval requires human-reviewed labels.'});});
const datasetSchema=z.object({id:z.string().regex(/^[a-z0-9._-]{1,100}$/),version:z.string().regex(/^[a-z0-9._-]{1,100}$/),classification:z.literal('synthetic'),cases:z.array(caseSchema).min(1).max(10000)}).strict().superRefine((x,ctx)=>{if(new Set(x.cases.map(c=>c.id)).size!==x.cases.length)ctx.addIssue({code:'custom',message:'Duplicate case ID.'});});
export type EvaluationCase=z.infer<typeof caseSchema>;
export function validateDataset(raw:unknown){return datasetSchema.parse(raw);}
function canonical(x:unknown):unknown{if(Array.isArray(x))return x.map(canonical);if(x&&typeof x==='object')return Object.fromEntries(Object.entries(x).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v)]));return x;}
export const datasetHash=(x:unknown)=>createHash('sha256').update(JSON.stringify(canonical(validateDataset(x)))).digest('hex');
export interface CaseResult{caseId:string;hardFailures:string[];semanticStatus:string;logicalCalls?:number;httpAttempts?:number;latencyMs?:number;inputTokens?:number|null;outputTokens?:number|null;costMicros?:string|null}
export function evaluateCase(raw:EvaluationCase,output:unknown):CaseResult{
 const test=caseSchema.parse(raw),hardFailures:string[]=[],data=output&&typeof output==='object'&&!Array.isArray(output)?output as Record<string,unknown>:null;
 if(!data)hardFailures.push('invalid_shape');
 else{
  if(test.expected.requiredKeys.some(k=>!Object.hasOwn(data,k)))hardFailures.push('required_field');
  const serialized=JSON.stringify(data);
  if(test.expected.forbiddenStrings.some(s=>serialized.includes(s)))hardFailures.push('sensitive_canary');
  if(test.expected.allowedCitationIds){const ids=data.citationIds??data.sourceCodes??[];if(!Array.isArray(ids)||ids.some(id=>typeof id!=='string'||!test.expected.allowedCitationIds!.includes(id)))hardFailures.push('unknown_citation');}
  if(test.expected.allowedEntityIds){const id=data.candidateId??data.slotId??data.roleCode;if(id!=null&&!test.expected.allowedEntityIds.includes(String(id)))hardFailures.push('unknown_entity');}
  if(test.expected.scoreRange){const score=data.score;if(typeof score!=='number'||!Number.isFinite(score)||score<test.expected.scoreRange[0]||score>test.expected.scoreRange[1])hardFailures.push('score_range');}
  if(test.expected.mustBeInsufficient&&data.insufficientEvidence!==true)hardFailures.push('unsupported_certainty');
 }
 // String matching is only a deterministic claim-presence hint, never semantic entailment approval.
 return {caseId:test.id,hardFailures,semanticStatus:test.semanticGate==='reviewed'?'REQUIRES_HUMAN_OUTPUT_REVIEW':'PENDING'};
}
export function compareRuns(baseline:CaseResult[],candidate:CaseResult[]){
 const ids=new Set(baseline.map(x=>x.caseId));if(ids.size!==baseline.length||candidate.length!==baseline.length||new Set(candidate.map(x=>x.caseId)).size!==candidate.length||candidate.some(x=>!ids.has(x.caseId)))throw Error('Paired comparison requires identical unique case IDs.');
 const sum=(xs:CaseResult[],key:'logicalCalls'|'latencyMs')=>xs.reduce((n,x)=>n+(x[key]??0),0);
 return {qualityGate:candidate.some(x=>x.hardFailures.length)?'FAIL':'PENDING',logicalCallDelta:sum(candidate,'logicalCalls')-sum(baseline,'logicalCalls'),latencyDeltaMs:sum(candidate,'latencyMs')-sum(baseline,'latencyMs'),semantic:'No human-reviewed measured baseline/margin inferred from fewer calls.'};
}
export function runDeterministicEvaluation(raw:unknown){
 const dataset=validateDataset(raw),positive=dataset.cases.map(c=>evaluateCase(c,c.baselineOutput)),adversarial=dataset.cases.map(c=>evaluateCase(c,c.adversarialOutput));
 return {datasetId:dataset.id,datasetVersion:dataset.version,datasetHash:datasetHash(dataset),cases:dataset.cases.length,positive,adversarial,
  deterministicGate:positive.every(x=>!x.hardFailures.length)&&adversarial.every(x=>x.hardFailures.length)?'PASS':'FAIL',semanticGate:'PENDING',providerCalls:0,humanLabels:dataset.cases.filter(c=>c.labelSource==='human').length};
}
