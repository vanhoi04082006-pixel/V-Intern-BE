import { qualityLangsmithClient } from './langsmith-quality-client';
import { prepareQualityDataset,registerQualityDataset,publishQualityExperiment } from './langsmith-quality';
import { sampleContentHash,type QualitySample,type QualityObservation } from './quality-acceptance';
const id='00000000-0000-4000-8000-000000000001';
const sample:QualitySample={id:'synthetic-sdk-case',kind:'cv',roleCode:'backend',split:'acceptance',classification:'synthetic',labelStatus:'AI_ASSISTED',labelAuthor:'fixture-author',rubricVersion:'fixture-v1',input:{sections:[{text:'Synthetic skill evidence'}]},expected:{score:60,scoreRange:[55,65],decision:'pass',roleCodes:['backend'],findings:[],evidence:['p1 synthetic skill'],rationale:'Provisional test label, never an actual reviewer approval.'},facets:[],pairId:null,technicalEvidence:[]};
const response=(value:unknown)=>new Response(JSON.stringify(value),{status:200,headers:{'content-type':'application/json'}});
it('uses the installed SDK dataset/multipart contract with stable IDs and separate references through a fixture transport',async()=>{
 const requests:string[]=[],examples:string[]=[];
 const fixture:typeof fetch=jest.fn(async(url,options)=>{
  const address=new URL(String(url));requests.push(address.pathname);expect(address.origin).toBe('https://api.smith.langchain.com');expect(options?.redirect).toBe('error');
  if(address.pathname==='/datasets')return response({id});
  if(address.pathname==='/info')return response({version:'0.17.0',instance_flags:{dataset_examples_multipart_enabled:true}});
  if(address.pathname.endsWith('/examples')){
   const form=options?.body as FormData;
   for(const [key,value]of form.entries())if(key.endsWith('.inputs')){const input=JSON.parse(await(value as Blob).text());expect(input.content).not.toHaveProperty('proposedCriteria');expect(input).not.toHaveProperty('reference');examples.push(key.replace(/\.inputs$/,''));}
   expect([...form.keys()].some(key=>key.endsWith('.outputs'))).toBe(true);return response({example_ids:examples});
  }
  if(address.pathname.startsWith('/examples/'))return response({id:address.pathname.split('/').at(-1),dataset_id:id});
  throw Error('Unexpected SDK request');
 });
 const result=await registerQualityDataset(qualityLangsmithClient('synthetic-key',fixture),[sample],{approvedSyntheticUpload:true,project:'vintern-test-quality',version:'v2',split:'acceptance'});
 expect(result.samples).toBe(1);expect(examples).toEqual(result.examples.map(e=>e.id));expect(requests).toContain(`/v1/platform/datasets/${id}/examples`);expect(result.independentQualityVerified).toBe(false);
});
it('publishes measured summaries and deterministic feedback without manufacturing human acceptance or inference spans',async()=>{
 const bodies:Record<string,unknown>[]=[];
 const plan=prepareQualityDataset([sample],{project:'vintern-test-quality',version:'v2',split:'acceptance'});
 const fixture:typeof fetch=jest.fn(async(url,options)=>{const address=new URL(String(url));if(address.pathname.startsWith('/datasets/'))return response({id,name:plan.name,description:plan.description});bodies.push(JSON.parse(options?.body instanceof Uint8Array?Buffer.from(options.body).toString('utf8'):String(options?.body)));return address.pathname==='/runs'?new Response(null,{status:202}):response({id});});
 const output:QualityObservation={sampleId:sample.id,sampleHash:sampleContentHash(sample),model:'synthetic-fixture',promptVersion:'fixture-v1',structuredValid:true,score:60,decision:'pass',roleCode:'backend',evidenceChecked:1,evidenceInvalid:0,questionRelevant:null,findings:[],repeatedGreetings:0,duplicateQuestions:0,answerLeakage:0,fabricatedReferences:0,technicalFailureRejections:0,unauthorizedAccess:0,duplicateSubmissions:0,duplicateAiJobs:0};
 const result=await publishQualityExperiment(qualityLangsmithClient('synthetic-key',fixture),[sample],[output],{approvedSyntheticUpload:true,project:'vintern-test-quality',version:'v2',split:'acceptance',datasetId:id,startedAt:'2026-12-04T00:00:00Z',completedAt:'2026-12-04T00:01:00Z'});
 expect(bodies.find(body=>body.run_type==='chain')).toMatchObject({name:'vintern-quality-evaluation-summary',outputs:{model:'synthetic-fixture'}});expect(bodies.some(body=>body.key==='structured_output_valid')).toBe(true);expect(result.report.independentAcceptance).toBe('BLOCKED BY MANUAL STEP');
});
it('does not retry or read remote error bodies and does not expose credentials/body diagnostics',async()=>{
 const cancel=jest.fn().mockResolvedValue(undefined),text=jest.fn().mockRejectedValue(Error('Private remote body must not be read'));
 const fixture:typeof fetch=jest.fn(async()=>({ok:false,status:503,body:{cancel},text})as unknown as Response);
 await expect(qualityLangsmithClient('synthetic-key',fixture).createDataset('fixture')).rejects.toThrow('QUALITY_EXPORT_FAILED');expect(fixture).toHaveBeenCalledTimes(1);expect(cancel).toHaveBeenCalledTimes(1);expect(text).not.toHaveBeenCalled();
});
it('refuses dataset enumeration and query parameters outside the SDK single-ID lookup',async()=>{
 const fixture:typeof fetch=jest.fn();await expect(qualityLangsmithClient('synthetic-key',fixture).readDataset({datasetName:'unapproved-dataset'})).rejects.toThrow('QUALITY_EXPORT_FAILED');expect(fixture).not.toHaveBeenCalled();
});
