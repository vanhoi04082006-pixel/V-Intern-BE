import { createHash } from 'node:crypto';
import { z } from 'zod';

export const LABEL_STATUSES=['DRAFT','AI_ASSISTED','DETERMINISTIC_VERIFIED','HUMAN_REVIEWED','INDEPENDENT_VERIFIED','DISPUTED','APPROVED'] as const;
export const QUALITY_TARGETS=Object.freeze({cvClassificationAccuracy:0.9,cvScoringMae:10,interviewScoringMae:10,roleMatchingAccuracy:0.9,questionRelevance:0.95,codePrecision:0.9,codeRecall:0.85,evidenceValidity:1,structuredValidity:1,repeatedGreetings:0,duplicateQuestions:0,answerLeakage:0,fabricatedReferences:0,technicalFailureRejections:0,unauthorizedAccess:0,duplicateSubmissions:0,duplicateAiJobs:0});
const uuidText=z.string().min(1).max(160);
const finding=z.object({id:uuidText,file:z.string().min(1).max(256),line:z.number().int().positive(),severity:z.enum(['critical','major','minor']),reason:z.string().min(5).max(2000)}).strict();
export const qualitySampleSchema=z.object({
 id:z.string().regex(/^[a-z0-9._-]{1,100}$/),kind:z.enum(['cv','interview','code','advisory']),roleCode:z.string().min(1).max(64),split:z.enum(['development','acceptance']),
 classification:z.literal('synthetic'),labelStatus:z.enum(LABEL_STATUSES),labelAuthor:z.string().min(1).max(100),rubricVersion:z.string().min(1).max(160),
 input:z.record(z.string(),z.unknown()),expected:z.object({score:z.number().min(0).max(100).nullable(),scoreRange:z.tuple([z.number().min(0).max(100),z.number().min(0).max(100)]).nullable(),decision:z.enum(['pass','fail','review']),roleCodes:z.array(z.string()).max(10),findings:z.array(finding).max(40),evidence:z.array(z.string().min(1).max(2000)).max(100),rationale:z.string().min(10).max(4000)}).strict(),
 facets:z.array(z.string().max(80)).max(30),pairId:z.string().max(100).nullable(),technicalEvidence:z.array(z.string().max(1000)).max(30),
}).strict().superRefine((sample,ctx)=>{
 if(sample.expected.scoreRange&&sample.expected.scoreRange[0]>sample.expected.scoreRange[1])ctx.addIssue({code:'custom',message:'Invalid score interval'});
 if(sample.expected.findings.some(f=>f.file.includes('..')||f.file.startsWith('/')||f.file.includes('\\')||f.file.includes(':')))ctx.addIssue({code:'custom',message:'Findings must reference relative fixture files'});
});
export type QualitySample=z.infer<typeof qualitySampleSchema>;
function canonical(value:unknown):unknown{return Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v)])):value;}
export const qualityHash=(value:unknown)=>createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
export const sampleContentHash=(raw:QualitySample)=>{const sample=qualitySampleSchema.parse(raw);return qualityHash({id:sample.id,kind:sample.kind,roleCode:sample.roleCode,split:sample.split,rubricVersion:sample.rubricVersion,input:sample.input,expected:sample.expected,facets:sample.facets,pairId:sample.pairId});};
/** Keep labels/reference answers outside inference inputs. Exported references live in outputs only. */
export function qualityModelInput(raw:QualitySample):Record<string,unknown>{
 const sample=qualitySampleSchema.parse(raw),input=sample.input;
 const keys=sample.kind==='cv'?['syntheticName','language','sections']:
  sample.kind==='interview'?['turns']:sample.kind==='code'?['files','commitSha','requirements','testCommand']:['agent','context','prompt'];
 const content=Object.fromEntries(keys.filter(key=>Object.hasOwn(input,key)).map(key=>[key,input[key]]));
 if(sample.kind==='interview'&&Array.isArray(content.turns))content.turns=content.turns.map((turn:Record<string,unknown>)=>({...turn,...(typeof turn.questionId==='string'?{questionId:qualityHash(turn.questionId).slice(0,16)}:{})}));
 return {caseKey:qualityHash(sample.id).slice(0,16),roleCode:sample.roleCode,...content};
}

export const reviewEventSchema=z.object({sampleId:uuidText,sampleHash:z.string().regex(/^[a-f0-9]{64}$/),rubricVersion:uuidText,previousStatus:z.enum(LABEL_STATUSES),status:z.enum(LABEL_STATUSES),reviewer:z.string().trim().min(2).max(100),reviewerRole:z.string().trim().min(3).max(150),reviewedAt:z.string().datetime({offset:true}),evidence:z.array(z.string().trim().min(3).max(2000)).min(1).max(30),reason:z.string().trim().min(10).max(4000),reviewerScore:z.number().min(0).max(100).nullable(),verdict:z.enum(['agree','disagree','needs_evidence']),independent:z.boolean(),acknowledgeHumanReview:z.literal(true)}).strict();
export type QualityReview=z.infer<typeof reviewEventSchema>;
/** Operator-entered reviewer provenance. Never creates human confirmation from model output. */
function validateReviewTransition(sample:QualitySample,priorEvents:QualityReview[],event:QualityReview){
 const current=priorEvents.at(-1)?.status??sample.labelStatus;
 if(priorEvents.length&&Date.parse(event.reviewedAt)<Date.parse(priorEvents[priorEvents.length-1].reviewedAt))throw Error('Review timestamps must retain chronological provenance');
 if(event.sampleId!==sample.id||event.sampleHash!==sampleContentHash(sample)||event.rubricVersion!==sample.rubricVersion||event.previousStatus!==current)throw Error('Stale review or dataset/rubric content mismatch');
 if(!['HUMAN_REVIEWED','INDEPENDENT_VERIFIED','DISPUTED','APPROVED'].includes(event.status))throw Error('Human review command cannot manufacture deterministic evidence or rewrite provisional labels');
 if(event.reviewer.toLowerCase()===sample.labelAuthor.toLowerCase())throw Error('The label author cannot independently review their own label');
 if(event.status==='HUMAN_REVIEWED'&&!['DRAFT','AI_ASSISTED','DETERMINISTIC_VERIFIED','DISPUTED'].includes(current))throw Error('Record a dispute before reopening an already reviewed label');
 if(event.status==='HUMAN_REVIEWED'&&event.independent)throw Error('Use INDEPENDENT_VERIFIED to record independent verification explicitly');
 if(event.status==='INDEPENDENT_VERIFIED'&&(current!=='HUMAN_REVIEWED'||!event.independent||!priorEvents.some(e=>e.status==='HUMAN_REVIEWED'&&e.reviewer.toLowerCase()!==event.reviewer.toLowerCase())))throw Error('Independent verification requires a separate prior human reviewer');
 if(event.status==='APPROVED'&&(current!=='INDEPENDENT_VERIFIED'||!priorEvents.some(e=>e.status==='INDEPENDENT_VERIFIED')||event.verdict!=='agree'))throw Error('Official approval requires resolved independent verification');
 if(event.verdict!=='agree'&&event.status!=='DISPUTED')throw Error('Disagreement must remain DISPUTED; expected outputs are immutable');
 return [...priorEvents,event];
}
export function applyQualityReview(raw:QualitySample,events:unknown[],eventRaw:unknown){
 const sample=qualitySampleSchema.parse(raw);let validated:QualityReview[]=[];
 for(const prior of events)validated=validateReviewTransition(sample,validated,reviewEventSchema.parse(prior));
 return validateReviewTransition(sample,validated,reviewEventSchema.parse(eventRaw));
}

export interface QualityObservation {
 sampleId:string;sampleHash:string;model:string;promptVersion:string;structuredValid:boolean;
 score:number|null;decision:'pass'|'fail'|'review'|'technical_failure';roleCode:string|null;
 evidenceChecked:number;evidenceInvalid:number;questionRelevant:boolean|null;
 findings:Array<{file:string;line:number;matchedExpectedId:string|null;humanMatchVerified:boolean}>;
 repeatedGreetings:number;duplicateQuestions:number;answerLeakage:number;fabricatedReferences:number;
 technicalFailureRejections:number;unauthorizedAccess:number;duplicateSubmissions:number;duplicateAiJobs:number;
}
const counter=z.number().int().nonnegative();
export const qualityObservationSchema=z.object({sampleId:uuidText,sampleHash:z.string().regex(/^[a-f0-9]{64}$/),model:uuidText,promptVersion:uuidText,structuredValid:z.boolean(),score:z.number().min(0).max(100).nullable(),decision:z.enum(['pass','fail','review','technical_failure']),roleCode:z.string().max(64).nullable(),evidenceChecked:counter,evidenceInvalid:counter,questionRelevant:z.boolean().nullable(),findings:z.array(z.object({file:z.string().max(256),line:z.number().int().positive(),matchedExpectedId:z.string().max(160).nullable(),humanMatchVerified:z.boolean()}).strict()).max(40),repeatedGreetings:counter,duplicateQuestions:counter,answerLeakage:counter,fabricatedReferences:counter,technicalFailureRejections:counter,unauthorizedAccess:counter,duplicateSubmissions:counter,duplicateAiJobs:counter}).strict();
export function qualityMetrics(rawSamples:QualitySample[],observations:QualityObservation[],reviews:Record<string,unknown[]>={}){
 observations=observations.map(o=>qualityObservationSchema.parse(o));
 const samples=rawSamples.map(s=>qualitySampleSchema.parse(s)),byId=new Map(samples.map(s=>[s.id,s]));
 if(byId.size!==samples.length||new Set(observations.map(o=>o.sampleId)).size!==observations.length)throw Error('Each sample/output must have one unique ID; aggregate repeated runs separately');
 const confusion={trueAcceptance:0,trueRejection:0,falseAcceptance:0,falseRejection:0,review:0,technicalFailure:0},errors={repeatedGreetings:0,duplicateQuestions:0,answerLeakage:0,fabricatedReferences:0,technicalFailureRejections:0,unauthorizedAccess:0,duplicateSubmissions:0,duplicateAiJobs:0};
 const maes:{cv:number[];interview:number[]}={cv:[],interview:[]};let classified=0,correct=0,matchedRoles=0,roleCount=0,relevant=0,questionCount=0,evidence=0,invalidEvidence=0,validStructured=0,trueFindings=0,predictedFindings=0,expectedFindings=0,manualReviewBypassed=0;
 const groups:Record<string,{samples:number;falseAcceptance:number;falseRejection:number;absoluteScoreError:number[]}>=Object.create(null) as Record<string,{samples:number;falseAcceptance:number;falseRejection:number;absoluteScoreError:number[]}>;
 for(const output of observations){
  const sample=byId.get(output.sampleId);if(!sample||sampleContentHash(sample)!==output.sampleHash||!output.model||!output.promptVersion)throw Error('Output must match the immutable sample/model/prompt version');
  const counts=[output.evidenceChecked,output.evidenceInvalid,...Object.keys(errors).map(k=>output[k as keyof typeof errors])];if(counts.some(n=>!Number.isSafeInteger(n)||n<0)||output.evidenceInvalid>output.evidenceChecked||typeof output.structuredValid!=='boolean'||output.score!==null&&(!Number.isFinite(output.score)||output.score<0||output.score>100))throw Error('Invalid measured quality evidence');
  if(output.structuredValid)validStructured++;evidence+=output.evidenceChecked;invalidEvidence+=output.evidenceInvalid;
  for(const key of Object.keys(errors) as Array<keyof typeof errors>)if(key!=='fabricatedReferences'&&key!=='technicalFailureRejections')errors[key]+=output[key];
  errors.technicalFailureRejections+=Math.max(output.technicalFailureRejections,!output.structuredValid&&output.decision==='fail'?1:0);
  if(sample.expected.decision==='review'&&['pass','fail'].includes(output.decision))manualReviewBypassed++;
  const files=sample.kind==='code'?sample.input.files as Record<string,string>:null;
  const fabricated=files?output.findings.filter(f=>!Object.hasOwn(files,f.file)||f.line>files[f.file].trimEnd().split('\n').length).length:0;
  errors.fabricatedReferences+=Math.max(output.fabricatedReferences,fabricated);
  if(output.questionRelevant!==null){questionCount++;if(output.questionRelevant)relevant++;}
  if(sample.expected.roleCodes.length){roleCount++;if(output.roleCode!==null&&sample.expected.roleCodes.includes(output.roleCode))matchedRoles++;}
  if(sample.kind==='cv'){
   if(output.decision==='technical_failure')confusion.technicalFailure++;
   else if(output.decision==='review'||sample.expected.decision==='review')confusion.review++;
   else{classified++;if(output.decision===sample.expected.decision)correct++;if(sample.expected.decision==='pass')confusion[output.decision==='pass'?'trueAcceptance':'falseRejection']++;else confusion[output.decision==='fail'?'trueRejection':'falseAcceptance']++;}
  }
  const scoreError=output.score!==null&&sample.expected.score!==null?Math.abs(output.score-sample.expected.score):null;
  if(scoreError!==null&&(sample.kind==='cv'||sample.kind==='interview'))maes[sample.kind].push(scoreError);
  for(const facet of [sample.roleCode,...sample.facets]){const group=groups[facet]??={samples:0,falseAcceptance:0,falseRejection:0,absoluteScoreError:[]};group.samples++;if(output.decision==='pass'&&sample.expected.decision==='fail')group.falseAcceptance++;if(output.decision==='fail'&&sample.expected.decision==='pass')group.falseRejection++;if(scoreError!==null)group.absoluteScoreError.push(scoreError);}
  if(sample.kind==='code'){
   expectedFindings+=sample.expected.findings.length;predictedFindings+=output.findings.length;const matched=new Set<string>();
   for(const f of output.findings){const expected=sample.expected.findings.find(e=>e.id===f.matchedExpectedId);if(expected&&f.humanMatchVerified&&f.file===expected.file&&f.line===expected.line&&!matched.has(expected.id)){trueFindings++;matched.add(expected.id);}}
  }
 }
 const ratio=(n:number,d:number)=>d?n/d:null,mean=(values:number[])=>values.length?values.reduce((a,b)=>a+b,0)/values.length:null;
 const metrics={cvClassificationAccuracy:ratio(correct,classified),cvScoringMae:mean(maes.cv),interviewScoringMae:mean(maes.interview),roleMatchingAccuracy:ratio(matchedRoles,roleCount),questionRelevance:ratio(relevant,questionCount),codePrecision:ratio(trueFindings,predictedFindings),codeRecall:ratio(trueFindings,expectedFindings),evidenceValidity:evidence?1-invalidEvidence/evidence:null,structuredValidity:ratio(validStructured,observations.length),...errors};
 const incompleteMeasurements=observations.filter(output=>{
  const sample=byId.get(output.sampleId)!;
  return output.decision==='technical_failure'||sample.expected.score!==null&&output.score===null||sample.expected.decision!=='review'&&output.decision==='review'||sample.kind==='interview'&&output.questionRelevant===null||output.evidenceChecked===0;
 }).map(o=>o.sampleId);
 const qualityGate=manualReviewBypassed===0&&incompleteMeasurements.length===0&&Object.entries(QUALITY_TARGETS).every(([key,target])=>{const value=metrics[key as keyof typeof metrics];return value!==null&&(key.endsWith('Mae')?value<=target:key in errors?value===0:value>=target);});
 const approved=samples.filter(sample=>{let events:QualityReview[]=[];for(const event of reviews[sample.id]??[])events=applyQualityReview(sample,events,event);return events.at(-1)?.status==='APPROVED'&&events.some(e=>e.status==='INDEPENDENT_VERIFIED');}).length;
 const sensitivity=ratio(confusion.trueAcceptance,confusion.trueAcceptance+confusion.falseRejection),specificity=ratio(confusion.trueRejection,confusion.trueRejection+confusion.falseAcceptance);
 const pairs=[...new Set(samples.map(s=>s.pairId).filter((id):id is string=>id!==null))].map(id=>{const members=samples.filter(s=>s.pairId===id),outputs=members.map(s=>observations.find(o=>o.sampleId===s.id)),scores=outputs.map(o=>o?.score);return {id,sampleIds:members.map(s=>s.id),split:members[0].split,complete:outputs.every(Boolean),scoreDelta:scores.length>1&&scores.every((s):s is number=>typeof s==='number')?Math.max(...scores)-Math.min(...scores):null,decisionDisagreement:outputs.every(Boolean)?new Set(outputs.map(o=>o!.decision)).size>1:null,scope:'Descriptive paired consistency; no fairness or semantic-quality claim'};});
 return {status:observations.length===samples.length&&qualityGate&&approved===samples.length?'VERIFIED':'NOT VERIFIED',scope:'Targets are technical acceptance objectives. Provisional labels cannot establish independent semantic acceptance.',sampleCount:samples.length,observedCount:observations.length,missingSamples:samples.filter(s=>!observations.some(o=>o.sampleId===s.id)).map(s=>s.id),incompleteMeasurements,approvedSamples:approved,independentAcceptance:approved===samples.length&&samples.length>0?'VERIFIED':'BLOCKED BY MANUAL STEP',metrics,confusion,classBalance:{pass:samples.filter(s=>s.kind==='cv'&&s.expected.decision==='pass').length,fail:samples.filter(s=>s.kind==='cv'&&s.expected.decision==='fail').length,review:samples.filter(s=>s.kind==='cv'&&s.expected.decision==='review').length,sensitivity,specificity,balancedAccuracy:sensitivity!==null&&specificity!==null?(sensitivity+specificity)/2:null},manualReviewBypassed,counts:{classified,roleCount,questionCount,evidenceChecked:evidence,trueFindings,predictedFindings,expectedFindings},groups,pairs,targets:QUALITY_TARGETS};
}
