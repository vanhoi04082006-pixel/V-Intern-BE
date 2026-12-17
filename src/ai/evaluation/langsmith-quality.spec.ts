import { prepareQualityDataset,publishQualityExperiment,registerQualityDataset } from './langsmith-quality';
import type { Client } from 'langsmith';
import {qualityModelInput,type QualitySample} from './quality-acceptance';
const sample:QualitySample={id:'synthetic-quality',kind:'cv',roleCode:'backend',split:'acceptance',classification:'synthetic',labelStatus:'AI_ASSISTED',labelAuthor:'codex-provisional',rubricVersion:'published-v5',input:{text:'Synthetic evidence only'},expected:{score:60,scoreRange:[55,65],decision:'pass',roleCodes:['backend'],findings:[],evidence:['Synthetic skill evidence'],rationale:'Provisional labels awaiting appropriate human review.'},facets:['near-threshold'],pairId:null,technicalEvidence:[]};
it('exports actual synthetic content/reference scores into a distinct immutable acceptance dataset without claiming human approval',async()=>{
 const sink={createDataset:jest.fn().mockResolvedValue({id:'00000000-0000-4000-8000-000000000001'}),createExamples:jest.fn()};const result=await registerQualityDataset(sink,[sample],{approvedSyntheticUpload:true,project:'vintern-test-quality',version:'v1',split:'acceptance'});
 expect(sink.createExamples).toHaveBeenCalledWith(expect.objectContaining({inputs:[expect.objectContaining({content:qualityModelInput(sample)})],referenceOutputs:[expect.objectContaining({reference:sample.expected,labelStatus:'AI_ASSISTED',semanticAcceptance:'PENDING'})]}));expect(result.independentQualityVerified).toBe(false);
});
it('never sends proposed scores, reference answers, expected test results or reviewer decisions in model inputs',()=>{
 const hidden={technical:90,soft:95,referenceAnswer:'REFERENCE_CANARY',proposedCriteria:{content:{level:4}},expectedTestExit:0,requiresHumanReview:true,turns:[{text:'Delivered question'}],sections:[{text:'Actual CV'}],files:{'a.cjs':'return 1'},reviewerRole:'REVIEWER_CANARY'};
 for(const kind of ['cv','interview','code'] as const){const input=qualityModelInput({...sample,kind,input:hidden});expect(JSON.stringify(input)).not.toMatch(/REFERENCE_CANARY|REVIEWER_CANARY|technical|proposedCriteria|expectedTestExit/);expect(input).toHaveProperty(kind==='cv'?'sections':kind==='interview'?'turns':'files');}
});
it('hides descriptive sample IDs, file names, layout grades and question IDs from inference inputs',()=>{
 const cv=qualityModelInput({...sample,id:'cv-backend-excellent',input:{documentPath:'cv/excellent.pdf',layout:'multipage-difficult',sections:[{text:'Actual evidence'}]}});
 expect(JSON.stringify(cv)).not.toMatch(/excellent|difficult|documentPath/);
 const interview=qualityModelInput({...sample,kind:'interview',input:{turns:[{questionId:'interview-weak-q1',text:'Delivered question'},{questionId:'interview-weak-q1',text:'Candidate answer'}]}});
 expect(JSON.stringify(interview)).not.toContain('weak');expect((interview.turns as Array<{questionId:string}>)[0].questionId).toBe((interview.turns as Array<{questionId:string}>)[1].questionId);
});
it('prepares split exports offline with stable example identities and refuses a flag claiming human approval',()=>{
 const options={project:'vintern-test-quality',version:'v2',split:'acceptance' as const};
 expect(prepareQualityDataset([sample],options)).toEqual(prepareQualityDataset([sample],options));
 expect(()=>prepareQualityDataset([{...sample,labelStatus:'HUMAN_REVIEWED'}],options)).toThrow('review ledger');
});
it('does not invent an experiment when model outputs have not been collected',async()=>{
 const sink={readDataset:jest.fn(),createProject:jest.fn(),createRun:jest.fn(),createFeedback:jest.fn()} as unknown as Pick<Client,'readDataset'|'createProject'|'createRun'|'createFeedback'>;
 await expect(publishQualityExperiment(sink,[sample],[],{approvedSyntheticUpload:true,project:'vintern-test-quality',version:'v2',split:'acceptance',datasetId:'00000000-0000-4000-8000-000000000001',startedAt:'2026-12-04T00:00:00Z',completedAt:'2026-12-04T00:01:00Z'})).rejects.toThrow('No measured');
 expect(sink.createProject).not.toHaveBeenCalled();
});
it('refuses unapproved exports and never mixes prompt-development samples with final acceptance',async()=>{
 const sink={createDataset:jest.fn(),createExamples:jest.fn()};await expect(registerQualityDataset(sink,[sample],{approvedSyntheticUpload:false,project:'vintern-test-quality',version:'v1',split:'acceptance'})).rejects.toThrow('approved');await expect(registerQualityDataset(sink,[sample],{approvedSyntheticUpload:true,project:'vintern-production',version:'v1',split:'acceptance'})).rejects.toThrow();expect(sink.createDataset).not.toHaveBeenCalled();
});
