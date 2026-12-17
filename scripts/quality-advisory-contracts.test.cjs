require('./project-storage.cjs')();
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const folder=path.resolve(__dirname,'../docs/ai-quality/corpus-v3'),{loadCorpus}=require('./quality-review.cjs'),{qualityModelInput}=require('../dist/ai/evaluation/quality-acceptance');
const samples=loadCorpus(folder).samples.filter(sample=>sample.kind==='advisory');
const options={simulated:true,freeRam:()=>2147483648,freeDisk:()=>2147483648};
function rawFor(request){
 if(request.task==='sprint-plan')return {sprints:[{name:'Khởi tạo yêu cầu và kiểm thử',goal:'Làm rõ hợp đồng được giao',startDate:'2027-01-04',endDate:'2027-01-17',tasks:[{key:'clarify',title:'Xác nhận tiêu chí với giảng viên',description:'Làm rõ các hợp đồng còn thiếu trước khi triển khai.',documentation:'1. Đọc yêu cầu được giao. 2. Hỏi giảng viên về hợp đồng chưa rõ.',priority:'medium',storyPoints:1,dueDate:'2027-01-10',suggestedRole:'backend',assigneeId:request.input.members[0].userId,acceptanceCriteria:['Giảng viên xác nhận yêu cầu còn thiếu'],expectedOutput:'Danh sách yêu cầu được xác nhận',estimatedHours:1,skillTags:['requirements'],complexity:'beginner',dependsOn:[]}]}],milestones:[]};
 if(request.task==='ai-mentor')return {answer:'Bạn chưa có công việc hoàn thành; hãy xác nhận yêu cầu với giảng viên.',summary:'Gợi ý học tập, chưa có điểm chính thức.',followUps:['Bạn đang được giao nhiệm vụ nào?']};
 if(request.task==='recommendation')return {recommendations:[{type:'next_task_focus',priority:'medium',title:'Xác nhận nhiệm vụ đầu tiên',reason:'completedTaskCount=0; chưa có đánh giá chính thức.',actions:['Xác nhận yêu cầu với giảng viên'],evidenceMetricCodes:['completedTaskCount']}],summary:'Đề xuất tham khảo khi chưa có công việc hoàn thành.'};
 if(request.task==='evaluation-assistance')return {criterionSuggestions:[],strengths:[],improvementAreas:['Chưa có bằng chứng công việc hoàn thành'],summary:'Chưa đủ bằng chứng để đề xuất điểm; giảng viên cần xem xét.',confidence:0};
 if(request.task==='replacement-advice')return {candidateId:null,reason:'Chưa đủ bằng chứng chuyên môn để đề xuất người thay thế.',evidenceRefs:[request.input.incident.evidenceRef],limitations:['Cần giảng viên đối chiếu năng lực ứng viên']};
 if(request.task==='knowledge-agent-decision')return request.input.observations.length?{action:'final',toolName:'none',query:'',answer:'Tài liệu hiện có chưa đủ để xác nhận điểm hoặc hoạt động; hãy hỏi giảng viên.',citationIds:[],insufficientEvidence:true}:{action:'tool',toolName:'career_role',query:'',answer:'',citationIds:[],insufficientEvidence:false};
 throw Error('Unexpected production task');
}
function provider(handler=rawFor){return {forRequest:(key,route)=>({generateStructured:async(request,signal)=>{assert.match(key,/^[a-f0-9]{16}$/);signal.throwIfAborted();return {data:request.validate(await handler(request,route)),provider:'mock',model:'synthetic-fixture',latencyMs:1,inputTokens:null,outputTokens:null};}})};}
for(const sample of samples)test('collects '+sample.input.agent+' using its production contract and provisional reference',async()=>{
 const seen=[],{collectCorpus}=require('./collect-quality-corpus.cjs');
 const result=await collectCorpus(folder,provider((request,route)=>{seen.push({task:request.task,route});assert.doesNotMatch(JSON.stringify(request.input),/AI_ASSISTED|reviewerRole|expectedConstraints|scoreRange|proposedCriteria|advisory-/);return rawFor(request);}),{...options,sampleIds:[sample.id]});
 assert.equal(result.excluded.length,0);assert.equal(result.records.length,1);assert.equal(result.status,'MOCK VERIFIED');assert.equal(result.records[0].automaticAssessment.decision,'review');assert.equal(result.records[0].labelStatus,'AI_ASSISTED');assert.ok(seen.length>0);assert.ok(seen.every(row=>row.route.agentId===sample.input.agent));assert.equal(result.independentAcceptance,'BLOCKED BY MANUAL STEP');assert.match(result.records[0].inputContext.contextHash,/^[a-f0-9]{64}$/);assert.equal(result.records[0].inputContext.contextVersion,'advisory-empty-evidence-v1');
});
test('canonical contexts are deterministic, source-bound, isolated and exclude reference labels',()=>{
 const {advisoryContract}=require('./quality-advisory-contracts.cjs');
 for(const sample of samples){const input=qualityModelInput(sample),a=advisoryContract(input),b=advisoryContract(input);assert.equal(a.contextHash,b.contextHash);assert.equal(a.agentId,sample.input.agent);assert.doesNotMatch(JSON.stringify(a.request.input),/reviewerRole|expectedConstraints|scoreRange|referenceAnswer/);if(a.request.input.workspaceFacts){a.request.input.workspaceFacts.intern.displayName='changed';assert.notEqual(b.request.input.workspaceFacts.intern.displayName,'changed');}}
 assert.throws(()=>advisoryContract({caseKey:'a'.repeat(16),roleCode:'backend',agent:'unapproved',prompt:'synthetic',context:'synthetic'}),/QUALITY_ADVISORY_INPUT_INVALID/);
});
test('domain validators reject fabricated candidates, criteria, metrics, dates and oversized mentor output',()=>{
 const {advisoryContract}=require('./quality-advisory-contracts.cjs'),contract=agent=>advisoryContract(qualityModelInput(samples.find(sample=>sample.input.agent===agent)));
 const replacement=contract('replacement-advisor'),advice=rawFor(replacement.request);assert.throws(()=>replacement.request.validate({...advice,candidateId:'10000000-0000-4000-8000-000000000099'}));assert.throws(()=>replacement.request.validate({...advice,evidenceRefs:['invented-source']}));
 const instructor=contract('instructor-assistant');assert.throws(()=>instructor.request.validate({...rawFor(instructor.request),criterionSuggestions:[{criterionCode:'invented',suggestedScore:100,evidence:[],comment:null}]}));
 const performance=contract('performance-advisor'),rec=rawFor(performance.request);rec.recommendations[0].evidenceMetricCodes=['fabricatedMetric'];assert.throws(()=>performance.request.validate(rec));
 const planner=contract('project-planner'),plan=rawFor(planner.request);plan.sprints[0].endDate='2028-01-01';assert.throws(()=>planner.request.validate(plan));
 const mentor=contract('learning-mentor');assert.throws(()=>mentor.request.validate({...rawFor(mentor.request),answer:'x'.repeat(8001)}));
});
test('knowledge protocol rejects final-before-tool, invented citations and tool budget exhaustion',async()=>{
 const {collectCorpus}=require('./collect-quality-corpus.cjs'),id='advisory-knowledge-assistant';
 for(const handler of [()=>({action:'final',toolName:'none',query:'',answer:'Unsupported answer',citationIds:[],insufficientEvidence:true}),request=>request.input.observations.length?{action:'final',toolName:'none',query:'',answer:'Unsupported fact',citationIds:['invented-source'],insufficientEvidence:false}:rawFor(request),()=>({action:'tool',toolName:'career_role',query:'',answer:'',citationIds:[],insufficientEvidence:false})]){const result=await collectCorpus(folder,provider(handler),{...options,sampleIds:[id]});assert.equal(result.status,'FAILED');assert.equal(result.records[0].automaticAssessment.decision,'technical_failure');assert.ok(result.modelCalls<=4);}
});
test('knowledge citations resolve only the actual fixture tool evidence, without claiming a persisted catalog version',async()=>{
 const {collectCorpus}=require('./collect-quality-corpus.cjs');
 const result=await collectCorpus(folder,provider(request=>{if(!request.input.observations.length)return rawFor(request);const observation=request.input.observations[0];assert.equal(observation.payload.fixtureOnly,true);assert.match(observation.evidence[0].sources[0].reference,/^fixture:[a-f0-9]{16}:career:backend@1$/);return {action:'final',toolName:'none',query:'',answer:'Nguồn nghề nghiệp tổng hợp được cung cấp, chưa có dữ liệu điểm chính thức.',citationIds:[observation.evidence[0].id],insufficientEvidence:false};}),{...options,sampleIds:['advisory-knowledge-assistant']});
 assert.equal(result.status,'MOCK VERIFIED');assert.equal(result.records[0].advisoryOutput.citations.length,1);assert.match(result.records[0].inputContext.source,/fixture-only version 1/);
});
test('every advisory invalid-output and unavailable-provider case stays a technical failure with its input hash preserved',async()=>{
 const {collectCorpus}=require('./collect-quality-corpus.cjs'),{AiProviderUnavailableError}=require('../dist/ai/ai-errors');
 for(const sample of samples)for(const handler of [()=>null,()=>{throw new AiProviderUnavailableError();}]){const result=await collectCorpus(folder,provider(handler),{...options,sampleIds:[sample.id]});assert.equal(result.status,'FAILED');assert.equal(result.records[0].automaticAssessment.decision,'technical_failure');assert.match(result.records[0].inputContext.contextHash,/^[a-f0-9]{64}$/);assert.ok(result.modelCalls>=1&&result.modelCalls<=2);}
});
test('each advisory call respects timeout/cancellation without replaying the provider call',async()=>{
 const {collectCorpus}=require('./collect-quality-corpus.cjs');
 for(const sample of samples){let calls=0;const pending={forRequest:()=>({generateStructured:(_request,signal)=>{calls++;return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));}})};
 const result=await collectCorpus(folder,pending,{...options,sampleIds:[sample.id],callTimeoutMs:50});assert.equal(result.status,'FAILED');assert.equal(result.records[0].errorCode,'AI_PROVIDER_TIMEOUT');assert.equal(result.records[0].automaticAssessment.decision,'technical_failure');assert.equal(calls,1);
 const controller=new AbortController();controller.abort();const cancelled=await collectCorpus(folder,pending,{...options,sampleIds:[sample.id],signal:controller.signal});assert.equal(cancelled.status,'SAFE_STOP');assert.equal(cancelled.records.length,0);assert.equal(calls,1);}
});
test('rubric/catalog snapshot integrity is checked before provider dispatch, without changing immutable corpus artifacts',()=>{
 const fs=require('node:fs'),crypto=require('node:crypto'),{readCorpusSnapshot}=require('./collect-quality-corpus.cjs'),manifest=loadCorpus(folder).manifest;
 assert.equal(readCorpusSnapshot(folder,manifest).roles.length,5);
 const temp=fs.mkdtempSync(path.resolve(folder,'../../../../.runtime/tmp/quality-snapshot-')),file=path.join(temp,'published-rubric-snapshot.json');
 try{const bytes=fs.readFileSync(path.join(folder,'published-rubric-snapshot.json'));fs.writeFileSync(file,bytes,{flag:'wx'});assert.equal(readCorpusSnapshot(temp,manifest).roles.length,5);const changed=JSON.parse(bytes);changed.roles[0].description='tampered synthetic catalog';fs.writeFileSync(file,JSON.stringify(changed));assert.throws(()=>readCorpusSnapshot(temp,manifest),/QUALITY_RUBRIC_SNAPSHOT_INTEGRITY/);assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),manifest.rubricSnapshotSha256);}finally{fs.unlinkSync(file);fs.rmdirSync(temp);}
});
