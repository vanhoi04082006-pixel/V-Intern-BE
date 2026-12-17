require('./project-storage.cjs')();
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {collectCorpus}=require('./collect-quality-corpus.cjs');
const {AiInvalidResponseError,AiProviderUnavailableError}=require('../dist/ai/ai-errors');
const folder=path.resolve(__dirname,'../docs/ai-quality/corpus-v3');
const options={simulated:true,freeRam:()=>2147483648,freeDisk:()=>2147483648,storage:{extract:async()=>({segments:[{ref:'p1',text:'TypeScript validation and SQL transactions.'}]}),countPdfPages:async()=>1}};
const item={level:3,reason:'Synthetic fixture observation',ref:null,quote:null,page:1};
function fixtureProvider(handler){return {forRequest:(caseKey,route)=>({generateStructured:async(request,signal)=>{assert.match(caseKey,/^[a-f0-9]{16}$/);signal.throwIfAborted();const raw=await handler(request,route);return {provider:'mock',model:'synthetic-fixture',latencyMs:1,inputTokens:null,outputTokens:null,data:request.validate(raw)};}})};}
test('collects actual CV production stages without leaking oracle labels or writing any business mutation',async()=>{
 const tasks=[];const provider=fixtureProvider(request=>{tasks.push(request.task);assert.doesNotMatch(JSON.stringify(request.input),/proposedCriteria|scoreRange|AI_ASSISTED|excellent-vi/);
  if(request.task==='cv-quality-screening')return {content:item,layout:item,presentation:item,readability:item};
  if(request.task==='cv-analysis')return {confidence:.9,missing:[],facts:[{skill:'TypeScript',evidenceIndex:0}]};
  return {roleCode:'backend',factIndexes:[0],confidence:.9,reason:'Synthetic role match evidence'};
 });
 const result=await collectCorpus(folder,provider,{...options,sampleIds:['cv-backend-excellent-vi']});assert.equal(result.status,'MOCK VERIFIED');assert.deepEqual(tasks,['cv-quality-screening','cv-analysis','cv-role-match']);assert.equal(result.records[0].automaticAssessment.score,75);assert.equal(result.observations.length,0);assert.equal(result.independentAcceptance,'BLOCKED BY MANUAL STEP');
});
test('uses the production interview validator and backend >70 threshold without accepting provider decisions',async()=>{
 const provider=fixtureProvider(request=>{assert.equal(request.task,'recruitment-evaluation');assert.doesNotMatch(JSON.stringify(request.input),/referenceAnswer|technical.*70|excellent/);return {technicalScore:70,softSkillScore:70,criteria:['knowledge','communication','problem_solving','english','confidence','reasoning'].map(code=>({code,score:70,feedback:'Synthetic measured test feedback'})),strengths:['Synthetic valid criterion'],weaknesses:['Synthetic missing evidence'],feedback:'Synthetic validator fixture only',recommendedRole:'backend',passed:true};});
 const result=await collectCorpus(folder,provider,{...options,sampleIds:['interview-backend-excellent']});assert.equal(result.records[0].automaticAssessment.score,70);assert.equal(result.records[0].automaticAssessment.decision,'fail');assert.equal(result.status,'MOCK VERIFIED');
});
test('sends actual corpus type-tagged questions, answers, clarification and follow-up evidence without reference labels',async()=>{
 const inputs=[],provider=fixtureProvider(request=>{inputs.push(request.input);return {technicalScore:80,softSkillScore:80,criteria:['knowledge','communication','problem_solving','english','confidence','reasoning'].map(code=>({code,score:80,feedback:'Synthetic context contract fixture'})),strengths:['Synthetic evidence'],weaknesses:['Synthetic limit'],feedback:'Synthetic context fixture only',recommendedRole:null};});
 const ids=['interview-backend-excellent','interview-backend-follow-up','interview-backend-clarification'],result=await collectCorpus(folder,provider,{...options,sampleIds:ids});assert.equal(result.status,'MOCK VERIFIED');assert.equal(inputs.length,3);
 assert.ok(result.records.every(record=>record.automaticAssessment.decision==='pass'));
 for(const input of inputs){assert.equal(input.questions.length,1);assert.equal(input.answers.length,1);assert.match(input.questions[0].prompt,/Hai request cùng đặt suất cuối cùng/);assert.match(input.answers[0].answerText,/Tôi đặt điều kiện còn suất/);assert.doesNotMatch(JSON.stringify(input),/referenceAnswer|expectedConversationRules|reviewerRole|requiresHumanReview|technicalScore|scoreRange|excellent/);}
 const follow=inputs.find(input=>input.answers[0].followUp),original=require('./quality-review.cjs').loadCorpus(folder).samples.find(sample=>sample.id==='interview-backend-follow-up'),answers=original.input.turns.filter(turn=>turn.type==='answer');assert.ok(follow);assert.match(follow.answers[0].followUp.question,/test cụ thể/);assert.equal(follow.answers[0].answerText,answers[0].text);assert.equal(follow.answers[0].followUp.answer,answers[1].text);assert.notEqual(follow.answers[0].answerText,follow.answers[0].followUp.answer);
 const clarified=inputs.find(input=>input.questions[0].clarification);assert.ok(clarified);assert.match(clarified.questions[0].clarification,/Giữ nguyên business rules/);assert.doesNotMatch(clarified.answers[0].answerText,/Thầy\/cô có thể làm rõ/);
});
test('keeps the exact production interview pass boundary and ignores contradictory provider pass/fail fields',async()=>{
 for(const [score,expected]of [[69.9,'fail'],[70,'fail'],[70.1,'pass'],[80,'pass']]){
  const provider=fixtureProvider(()=>({technicalScore:score,softSkillScore:score,criteria:['knowledge','communication','problem_solving','english','confidence','reasoning'].map(code=>({code,score,feedback:'Synthetic boundary fixture'})),strengths:['Synthetic evidence'],weaknesses:['Synthetic limit'],feedback:'Synthetic threshold fixture only',recommendedRole:null,passed:expected==='fail',decision:expected==='pass'?'failed':'passed'}));
  const result=await collectCorpus(folder,provider,{...options,sampleIds:['interview-backend-excellent']});assert.equal(result.status,'MOCK VERIFIED');assert.equal(result.records[0].automaticAssessment.score,score);assert.equal(result.records[0].automaticAssessment.decision,expected);assert.equal(result.independentAcceptance,'BLOCKED BY MANUAL STEP');
 }
});
test('rejects empty, orphaned, duplicate or incorrectly typed transcript context before any model dispatch and preserves source input',()=>{
 const {interviewTranscriptInput}=require('./collect-quality-corpus.cjs'),question={type:'question',speaker:'interviewer',questionId:'q1',text:'A synthetic technical question?'},answer={type:'answer',speaker:'candidate',questionId:'q1',text:'A synthetic evidence-based answer.'};
 for(const turns of [[],[answer],[question,question,answer],[{...question,type:'unknown'},answer],[{...question,speaker:'candidate'},answer],[question,{...answer,questionId:'q2'}]])assert.throws(()=>interviewTranscriptInput({caseKey:'a'.repeat(16),roleCode:'backend',turns}),error=>error.code==='QUALITY_INTERVIEW_INPUT_INVALID');
 const input={caseKey:'a'.repeat(16),roleCode:'backend',turns:[question,answer]},before=structuredClone(input),actual=interviewTranscriptInput(input);assert.deepEqual(input,before);assert.equal(actual.questions.length,1);assert.equal(actual.answers[0].answerText,answer.text);
});
test('preserves the real question and separate submitted answer context for every immutable interview sample',()=>{
 const {interviewTranscriptInput}=require('./collect-quality-corpus.cjs'),{qualityModelInput}=require('../dist/ai/evaluation/quality-acceptance'),samples=require('./quality-review.cjs').loadCorpus(folder).samples.filter(sample=>sample.kind==='interview');assert.equal(samples.length,65);
 for(const sample of samples){const output=interviewTranscriptInput(qualityModelInput(sample)),questions=sample.input.turns.filter(turn=>turn.type==='question');assert.deepEqual(output.questions.map(question=>question.prompt),questions.map(question=>question.text));assert.equal(output.answers.length,questions.length);assert.ok(output.answers.every(answer=>answer.answerText.length>0));assert.doesNotMatch(JSON.stringify(output),/referenceAnswer|expectedConversationRules|requiresHumanReview|scoreRange/);}
});
test('invalid schema gets one bounded repair and an outage never becomes a business rejection',async()=>{
 let calls=0;const invalid=fixtureProvider(()=>{calls++;throw new AiInvalidResponseError('Synthetic invalid response');});
 const result=await collectCorpus(folder,invalid,{...options,sampleIds:['cv-backend-excellent-vi']});assert.equal(calls,2);assert.equal(result.records[0].status,'FAILED');assert.equal(result.records[0].automaticAssessment.decision,'technical_failure');
 const offline=await collectCorpus(folder,fixtureProvider(()=>{throw new AiProviderUnavailableError();}),{...options,sampleIds:['cv-backend-excellent-vi','cv-backend-excellent-en']});assert.equal(offline.modelCalls,1);assert.equal(offline.records[0].automaticAssessment.decision,'technical_failure');assert.equal(offline.unprocessed.length,1);
});
test('resource and cancellation guards stop before dispatch and unknown/duplicate selection is rejected',async()=>{
 let calls=0;const provider=fixtureProvider(()=>{calls++;throw Error('Must not dispatch');}),controller=new AbortController();controller.abort();
 const low=await collectCorpus(folder,provider,{...options,freeRam:()=>1,sampleIds:['cv-backend-excellent-vi']});assert.equal(low.status,'SAFE_STOP');
 const cancelled=await collectCorpus(folder,provider,{...options,signal:controller.signal,sampleIds:['cv-backend-excellent-vi']});assert.equal(cancelled.status,'SAFE_STOP');assert.equal(calls,0);
 await assert.rejects(collectCorpus(folder,provider,{...options,sampleIds:['cv-backend-excellent-vi','cv-backend-excellent-vi']}),/unique/);
});
test('code review validates concrete source references and preserves unavailable official execution evidence',async()=>{
 const provider=fixtureProvider(request=>{assert.equal(request.task,'review_student_code');assert.deepEqual(request.input.trustedTests,{status:'not_configured'});assert.equal(request.input.files.some(f=>f.path==='subject.cjs'),true);return {rubric:{functional:90,quality:90,testing:90,errors:90,security:90,dod:90},summary:'Synthetic static assessment fixture only',findings:[],limitations:['No signed execution receipt available']};});
 const result=await collectCorpus(folder,provider,{...options,sampleIds:['code-correct-total']});assert.equal(result.status,'MOCK VERIFIED');assert.equal(result.records[0].automaticAssessment.score,90);assert.equal(result.records[0].automaticAssessment.decision,'review');
});
