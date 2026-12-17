import { applyQualityReview,qualityHash,qualityMetrics,sampleContentHash,type QualitySample,type QualityObservation } from './quality-acceptance';
const sample:QualitySample={id:'cv-borderline',kind:'cv',roleCode:'backend',split:'acceptance',classification:'synthetic',labelStatus:'AI_ASSISTED',labelAuthor:'codex-provisional',rubricVersion:'cv-45-25-15-15-v1',input:{text:'Synthetic evidence'},expected:{score:60,scoreRange:[55,65],decision:'pass',roleCodes:['backend'],findings:[],evidence:['p1 skill API'],rationale:'Provisional labels need human review.'},facets:['near-threshold'],pairId:null,technicalEvidence:[]};
const observation:QualityObservation={sampleId:sample.id,sampleHash:sampleContentHash(sample),model:'fixture:local',promptVersion:'fixture-v1',structuredValid:true,score:59,decision:'fail',roleCode:'backend',evidenceChecked:1,evidenceInvalid:0,questionRelevant:null,findings:[],repeatedGreetings:0,duplicateQuestions:0,answerLeakage:0,fabricatedReferences:0,technicalFailureRejections:0,unauthorizedAccess:0,duplicateSubmissions:0,duplicateAiJobs:0};
const review={sampleId:sample.id,sampleHash:sampleContentHash(sample),rubricVersion:sample.rubricVersion,previousStatus:'AI_ASSISTED',status:'HUMAN_REVIEWED',reviewer:'Teacher A',reviewerRole:'IT lecturer',reviewedAt:'2026-12-04T00:00:00Z',evidence:['Reviewed the actual CV and rubric'],reason:'Rubric observations require confirmed evidence.',reviewerScore:60,verdict:'agree',independent:false,acknowledgeHumanReview:true};
it('computes false rejection/MAE and near-threshold error without claiming independent acceptance',()=>{
 const report=qualityMetrics([sample],[observation]);expect(report.metrics).toMatchObject({cvClassificationAccuracy:0,cvScoringMae:1,roleMatchingAccuracy:1,evidenceValidity:1,structuredValidity:1});expect(report.confusion.falseRejection).toBe(1);expect(report.groups['near-threshold'].falseRejection).toBe(1);expect(report.status).toBe('NOT VERIFIED');expect(report.independentAcceptance).toBe('BLOCKED BY MANUAL STEP');expect(report.metrics.codePrecision).toBeNull();
});
it('keeps technical failure separate from candidate rejection and does not manufacture unmeasured data',()=>{
 const report=qualityMetrics([sample],[{...observation,score:null,decision:'technical_failure',evidenceChecked:0}]);expect(report.confusion.technicalFailure).toBe(1);expect(report.confusion.falseRejection).toBe(0);expect(report.metrics.cvScoringMae).toBeNull();expect(report.metrics.cvClassificationAccuracy).toBeNull();expect(qualityMetrics([sample],[]).missingSamples).toEqual([sample.id]);
});
it('rejects changed expected outcomes, duplicate outputs, missing objective counters and stale review',()=>{
 expect(()=>qualityMetrics([sample],[{...observation,sampleHash:qualityHash('changed')}])).toThrow('immutable');expect(()=>qualityMetrics([sample],[observation,observation])).toThrow('unique');expect(()=>qualityMetrics([sample],[{...observation,duplicateAiJobs:undefined as unknown as number}])).toThrow();expect(()=>applyQualityReview(sample,[],{...review,sampleHash:qualityHash('changed')})).toThrow('Stale');
});
it('requires distinct reviewer provenance and independent verification before official approval',()=>{
 expect(()=>applyQualityReview(sample,[],{...review,reviewer:sample.labelAuthor})).toThrow('author');expect(()=>applyQualityReview(sample,[],{...review,status:'APPROVED'})).toThrow('independent');
 const first=applyQualityReview(sample,[],review);expect(()=>applyQualityReview(sample,first,{...review,previousStatus:'HUMAN_REVIEWED',status:'INDEPENDENT_VERIFIED',independent:true})).toThrow('separate');
 const second=applyQualityReview(sample,first,{...review,previousStatus:'HUMAN_REVIEWED',status:'INDEPENDENT_VERIFIED',independent:true,reviewer:'Senior B'});
 expect(applyQualityReview(sample,second,{...review,previousStatus:'INDEPENDENT_VERIFIED',status:'APPROVED',reviewer:'Owner C'}).at(-1)?.status).toBe('APPROVED');
});
it('disagreement stays disputed and cannot silently rewrite expected scores to make a model pass',()=>{
 expect(()=>applyQualityReview(sample,[],{...review,verdict:'disagree'})).toThrow('DISPUTED');
 const events=applyQualityReview(sample,[],{...review,status:'DISPUTED',verdict:'disagree'});expect(events[0].status).toBe('DISPUTED');expect(sample.expected.score).toBe(60);
});
it('does not silently exclude abstentions, outages, missing scores or unchecked evidence from qualification',()=>{
 for(const output of [{...observation,decision:'review' as const},{...observation,score:null},{...observation,evidenceChecked:0},{...observation,decision:'technical_failure' as const}])expect(qualityMetrics([sample],[output]).incompleteMeasurements).toEqual([sample.id]);
});
it('rejects forged review history and derives fabricated code references from fixture source',()=>{
 const forged={...review,status:'APPROVED'};expect(()=>qualityMetrics([sample],[observation],{[sample.id]:[forged]})).toThrow('independent');
 const code:QualitySample={...sample,id:'code-fixture',kind:'code',input:{files:{'subject.cjs':'return 1;\n'}}};
 const report=qualityMetrics([code],[{...observation,sampleId:code.id,sampleHash:sampleContentHash(code),findings:[{file:'private.cjs',line:1,matchedExpectedId:null,humanMatchVerified:false},{file:'subject.cjs',line:100,matchedExpectedId:null,humanMatchVerified:false}]}]);expect(report.metrics.fabricatedReferences).toBe(2);expect(report.metrics.codePrecision).toBe(0);
});
