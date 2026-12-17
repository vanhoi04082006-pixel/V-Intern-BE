/* Read-only model output collection. This never books interviews, mutates scores or calls external integrations. */
require('./project-storage.cjs')();
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {resolveProjectPath}=require('./project-storage.cjs'),{loadCorpus}=require('./quality-review.cjs');
const {qualityModelInput,sampleContentHash}=require('../dist/ai/evaluation/quality-acceptance');
const {cvQualityRequest,scoreCv}=require('../dist/applications/cv-screening.service');
const {IntakeAgents}=require('../dist/applications/intake-agents.service');
const {buildRecruitmentSystemPrompt,buildRecruitmentEvaluationInput,RECRUITMENT_EVALUATION_PROMPT_VERSION}=require('../dist/recruitment/recruitment-prompt');
const {validateDetailedRecruitmentEvaluation}=require('../dist/ai/evaluation-schema');
const {calculateOverallScore,decideRecruitment}=require('../dist/recruitment/scoring');
const {CODE_REVIEW_SYSTEM_PROMPT}=require('../dist/code-review/code-review-prompt');
const {codeReviewOutputSchema,validateCodeReview}=require('../dist/code-review/code-review-policy');
const {AiInvalidResponseError,aiErrorCode}=require('../dist/ai/ai-errors');
const {generateWithSchemaRepair}=require('../dist/ai/schema-repair');
const {withTimeout}=require('../dist/ai/ai-retry');
const {ConfigService}=require('@nestjs/config');
const {CvStorage}=require('../dist/applications/cv-storage');
const {collectAdvisory,routes:advisoryRoutes}=require('./quality-advisory-contracts.cjs');
const {collectConversation}=require('./quality-conversation-contracts.cjs');
const {collectCoordination}=require('./quality-coordination-contract.cjs');
const root=fs.realpathSync(path.resolve(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..')));
const stages={ 'cv-quality-screening':['cv-quality-screening','cv-quality-screening'],'cv-analysis':['cv-analyst','cv-analysis'],'cv-role-match':['role-matcher','cv-role-match'],'interview-coordination':['interview-coordinator','interview-coordination'],'recruitment-evaluation':['interview-evaluator','recruitment-evaluation'],'code_review':['code-reviewer','code_review'],'interview_conversation':['interview-conversation','interview_conversation'],'interview_clarification':['interview-conversation','interview_clarification'],...Object.fromEntries(Object.entries(advisoryRoutes).map(([agent,feature])=>[feature,[agent,feature]])) };
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function policyFor(sample,snapshot){
 const published=snapshot.rubrics.find(r=>sample.rubricVersion.includes('cv-published-v'+r.version+'-'));
 if(published)return JSON.parse(published.rubric);
 return {threshold:60,criteria:Object.fromEntries([['content',45],['layout',25],['presentation',15],['readability',15]].map(([key,weight])=>[key,{weight,instructions:'Assess '+key+' using only supplied work-related evidence and document observations; use null when unverifiable.'}])),examples:''};
}
function boundedJson(file){file=resolveProjectPath(root,file);if(fs.statSync(file).size>16777216)throw Error('Quality input limit');return JSON.parse(fs.readFileSync(file,'utf8'));}
function readCorpusSnapshot(folder,manifest){
 const file=resolveProjectPath(root,path.join(folder,'published-rubric-snapshot.json')),snapshot=boundedJson(file);
 if(!/^[a-f0-9]{64}$/.test(manifest.rubricSnapshotSha256??'')||sha(fs.readFileSync(file))!==manifest.rubricSnapshotSha256||!Array.isArray(snapshot.roles)||!Array.isArray(snapshot.rubrics))throw Error('QUALITY_RUBRIC_SNAPSHOT_INTEGRITY');
 return snapshot;
}
function supported(sample){return ['cv','interview','code'].includes(sample.kind)||sample.kind==='advisory'&&Object.hasOwn(advisoryRoutes,sample.input.agent);}
function interviewTranscriptInput(input){
 const invalid=()=>{const error=Error('Invalid bounded interview corpus context');error.code='QUALITY_INTERVIEW_INPUT_INVALID';throw error;};
 if(!input||typeof input!=='object'||typeof input.caseKey!=='string'||!input.caseKey||typeof input.roleCode!=='string'||!input.roleCode||!Array.isArray(input.turns)||input.turns.length<1||input.turns.length>100||Buffer.byteLength(JSON.stringify(input))>262144)invalid();
 const byId=new Map(),questions=[];
 for(const turn of input.turns){
  if(!turn||typeof turn!=='object'||Array.isArray(turn)||!['greeting','question','answer','follow-up','clarification'].includes(turn.type)||!['interviewer','candidate'].includes(turn.speaker)||typeof turn.text!=='string'||!turn.text.trim())invalid();
  if(turn.type==='greeting'){if(turn.speaker!=='interviewer')invalid();continue;}
  if(typeof turn.questionId!=='string'||!turn.questionId||turn.questionId.length>160)invalid();
  if(turn.type==='question'){
   if(turn.speaker!=='interviewer'||byId.has(turn.questionId))invalid();
   const item={position:questions.length+1,prompt:turn.text,category:'technical',answers:[],clarifications:[],followUp:null};byId.set(turn.questionId,item);questions.push(item);continue;
  }
  const question=byId.get(turn.questionId);if(!question)invalid();
  if(turn.type==='answer'){
   if(turn.speaker!=='candidate')invalid();if(question.followUp)question.followUp.answers.push(turn.text);else question.answers.push(turn.text);
  }else if(turn.type==='follow-up'){
   if(turn.speaker!=='interviewer'||question.followUp||!question.answers.length)invalid();question.followUp={question:turn.text,answers:[]};
  }else if(turn.speaker==='interviewer')question.clarifications.push(turn.text);
 }
 if(!questions.length)invalid();
 return buildRecruitmentEvaluationInput({sessionId:input.caseKey,roleCode:input.roleCode,questions:questions.map(q=>({position:q.position,category:q.category,prompt:q.prompt,...(q.clarifications.length?{clarification:q.clarifications.join('\n')}:{})})),answers:questions.map(q=>({position:q.position,answerText:q.answers.join('\n'),...(q.followUp?{followUp:{question:q.followUp.question,answer:q.followUp.answers.join('\n')}}:{})}))});
}
async function collectCorpus(folder,provider,options={}){
 folder=resolveProjectPath(root,folder);const {samples,manifest}=loadCorpus(folder),selected=samples.filter(s=>(!options.split||s.split===options.split)&&(!options.sampleIds||options.sampleIds.includes(s.id)));
 if(!selected.length||selected.length>200||options.sampleIds&&(selected.length!==options.sampleIds.length||new Set(options.sampleIds).size!==options.sampleIds.length))throw Error('Select known bounded unique samples');
 if(options.includeConversation!==undefined&&typeof options.includeConversation!=='boolean')throw Error('Explicit boolean conversation scope required');
 if(options.includeCoordination!==undefined&&typeof options.includeCoordination!=='boolean')throw Error('Explicit boolean coordination scope required');
 const duration=options.maxDurationMs??60000,perCall=options.callTimeoutMs??15000;
 if(!Number.isInteger(duration)||duration<100||duration>600000||!Number.isInteger(perCall)||perCall<50||perCall>180000)throw Error('Bounded evaluation duration required');
 const snapshot=readCorpusSnapshot(folder,manifest),records=[],start=Date.now(),startedAt=new Date().toISOString(),storage=options.storage??new CvStorage(new ConfigService({...process.env,PROJECT_STORAGE_ROOT:root}));
 const result={status:'NOT VERIFIED',scope:'Read-only corpus output collection using all12 production Agent contracts plus CV quality over hash-bound synthetic contexts, when optional conversation/coordination scopes are enabled. Excludes SQL workflow lifecycle, authorization and final human acceptance',conversationIncluded:options.includeConversation===true,coordinationIncluded:options.includeCoordination===true,corpusHash:manifest.samplesSha256,startedAt,simulated:options.simulated===true,modelCalls:0,records,excluded:selected.filter(s=>!supported(s)).map(s=>({sampleId:s.id,reason:'No production contract adapter for this bounded sample'})),observations:[],manualMeasurementsRequired:['Evidence relevance/validity','Code finding precision/recall matches','Question relevance and conversational violations','Unauthorized/duplicate mutation counters require HTTP/domain evidence, not provider outputs']};
 let stop=false;
 const flush=()=>options.checkpoint?.(result);
 for(const sample of selected.filter(supported)){
  if(stop)break;
  const available=(options.freeRam??os.freemem)();
  if(available<536870912||Date.now()-start>=duration||(options.freeDisk??(()=>{const disk=fs.statfsSync(root);return disk.bavail*disk.bsize;}))()<1073741824){result.status='SAFE_STOP';result.reason='EVALUATION_RESOURCE_OR_TIME_BUDGET';break;}
  if(options.signal?.aborted){result.status='SAFE_STOP';result.reason='CANCELLED';break;}
  const record={sampleId:sample.id,sampleHash:sampleContentHash(sample),labelStatus:sample.labelStatus,stages:[],status:'NOT VERIFIED',automaticAssessment:null};records.push(record);flush();
  const bridge={generateStructuredWithRun:async invocation=>{
   const [agentId,featureId]=stages[invocation.feature]??[];if(!agentId)throw Error('Unsupported quality stage');
   const caseKey=qualityModelInput(sample).caseKey,selectedProvider=provider.forRequest(caseKey,{agentId,featureId}),request=invocation.request,entry={agentId,feature:featureId,promptVersion:invocation.promptVersion,requestHash:sha(JSON.stringify({task:request.task,systemPrompt:request.systemPrompt,input:request.input,schemaName:request.schemaName,outputSchema:request.outputSchema,modelOptions:request.modelOptions,document:request.document?{mimeType:request.document.mimeType,pageCount:request.document.pageCount,sha256:sha(request.document.data)}:undefined})),status:'NOT VERIFIED'};record.stages.push(entry);flush();result.modelCalls++;
   try{
    const remaining=duration-(Date.now()-start);if(remaining<=0)throw Error('SAFE_STOP_QUALITY_BUDGET');
    const output=await withTimeout(signal=>selectedProvider.generateStructured(invocation.request,signal),Math.min(perCall,remaining),options.signal);
    const normalized=output.data;if(Buffer.byteLength(JSON.stringify(normalized))>262144)throw Error('QUALITY_OUTPUT_LIMIT');
    Object.assign(entry,{status:options.simulated?'MOCK VERIFIED':'VERIFIED',provider:output.provider,model:output.model,latencyMs:output.latencyMs,inputTokens:output.inputTokens,outputTokens:output.outputTokens,output:normalized});flush();
    return {data:normalized,result:output,run:{id:crypto.randomUUID(),meaning:'Collector correlation only; not a persisted SQL AI run'}};
   }catch(error){Object.assign(entry,{status:'FAILED',errorCode:aiErrorCode(error)});flush();throw error;}
  }};
  try{
   if(sample.kind==='cv'){
    const document=resolveProjectPath(root,path.join(folder,sample.input.documentPath)),expected=manifest.artifacts.find(a=>path.resolve(folder,a.path)===document);
    if(!expected||fs.statSync(document).size>5242880)throw Error('CV fixture integrity');const bytes=fs.readFileSync(document);if(sha(bytes)!==expected.sha256)throw Error('CV fixture integrity');
    const parsed=await storage.extract(bytes,'application/pdf','synthetic.pdf'),pages=await storage.countPdfPages(bytes),policy=policyFor(sample,snapshot);
    const assessed=await generateWithSchemaRepair(bridge,{feature:'cv-quality-screening',promptVersion:'cv-quality-v2',request:cvQualityRequest(policy,bytes,pages,parsed.segments)},'Return the exact schema with exact source citations; use null for unverifiable evidence.');
    const intake=new IntakeAgents(bridge),facts=await intake.analyze('synthetic-qualification',caseKey(sample),1,parsed.segments),roles=snapshot.roles.map(role=>({code:role.code,name:role.name,requiredSkillsJson:role.requiredSkillsJson??'[]',description:role.description??''})),matched=await intake.match('synthetic-qualification',caseKey(sample),1,facts,roles);
    const score=scoreCv(assessed.data,policy);record.automaticAssessment={score,decision:score===null?'review':score>=policy.threshold?'pass':'fail',roleCode:matched.roleCode,requiresHumanReview:score===null||Math.abs(score-policy.threshold)<=10||facts.confidence<0.6||matched.confidence<0.6,meaning:'Derived proposal only; no persisted hiring decision or independent quality acceptance'};
    if(options.includeCoordination)await collectCoordination(qualityModelInput(sample),bridge,record,flush);
   }else if(sample.kind==='interview'){
    if(options.includeConversation)await collectConversation(qualityModelInput(sample),bridge,record,flush);
    const input=interviewTranscriptInput(qualityModelInput(sample));record.inputContext={transcriptSchema:'type-v1',questionCount:input.questions.length,answerCount:input.answers.length,followUpCount:input.answers.filter(answer=>answer.followUp).length,clarificationCount:input.questions.filter(question=>question.clarification).length};
    const allowed=snapshot.roles.map(r=>r.code),output=await generateWithSchemaRepair(bridge,{feature:'recruitment-evaluation',promptVersion:RECRUITMENT_EVALUATION_PROMPT_VERSION,request:{task:'recruitment-evaluation',schemaName:'RecruitmentEvaluation',systemPrompt:buildRecruitmentSystemPrompt(sample.roleCode),input,validate:raw=>validateDetailedRecruitmentEvaluation(raw,allowed),modelOptions:{maxOutputTokens:4096}}},'Return the six required dimensions and supported role codes; do not assign pass/fail authority.');
    const score=calculateOverallScore(output.data.technicalScore,output.data.softSkillScore);record.automaticAssessment={score,decision:decideRecruitment(score)==='passed'?'pass':'fail',requiresHumanReview:Math.abs(score-70)<=10,meaning:'Backend arithmetic only; conversation quality requires reviewing actual generation separately'};
   }else if(sample.kind==='advisory'){
    const advisory=await collectAdvisory(qualityModelInput(sample),bridge,snapshot,context=>{record.inputContext=context;flush();});record.automaticAssessment=advisory.automaticAssessment;record.advisoryOutput=advisory.data;
   }else{
    const files=Object.entries(sample.input.files).map(([name,content])=>({path:name,content,lineCount:content.split('\n').length,sha:sha(content),patch:''}));
    const output=await generateWithSchemaRepair(bridge,{feature:'code_review',promptVersion:'student-code-review-production-qualification-v1',request:{task:'review_student_code',schemaName:'StudentCodeReview',outputSchema:codeReviewOutputSchema,systemPrompt:CODE_REVIEW_SYSTEM_PROMPT,input:{taskSpecification:sample.input.requirements,files,commitSha:sample.input.commitSha,trustedTests:{status:'not_configured'},executionScope:'Corpus assertions do not constitute signed protected-runner execution evidence'},validate:raw=>validateCodeReview(raw,files),modelOptions:{maxOutputTokens:6000}}},'Return only the schema, existing files and valid 1-based lines; keep missing execution evidence explicit.');
    record.automaticAssessment={score:output.data.score,decision:'review',requiresHumanReview:true,meaning:'Static review proposal; no official execution receipt or instructor confirmation; expected-finding matches must be human-reviewed'};
   }
   record.status=options.simulated?'MOCK VERIFIED':'VERIFIED';
  }catch(error){record.status='FAILED';record.errorCode=error?.code==='QUALITY_INTERVIEW_INPUT_INVALID'?error.code:aiErrorCode(error);record.automaticAssessment={decision:'technical_failure',meaning:'Technical failure is never rejection'};if(['AI_PROVIDER_UNAVAILABLE','AI_PROVIDER_TIMEOUT','AI_PROVIDER_RATE_LIMITED'].includes(record.errorCode)||error.retryable||options.signal?.aborted){stop=true;result.reason='PROVIDER_UNAVAILABLE_OR_CANCELLED';}}
  flush();
 }
 result.completedAt=new Date().toISOString();result.durationMs=Date.now()-start;
 result.unprocessed=selected.filter(s=>supported(s)&&!records.some(record=>record.sampleId===s.id)).map(s=>s.id);
 if(result.status!=='SAFE_STOP')result.status=records.some(r=>r.status==='FAILED')?'FAILED':options.simulated&&records.length?'MOCK VERIFIED':'NOT VERIFIED';
 result.independentAcceptance='BLOCKED BY MANUAL STEP';flush();return result;
}
function caseKey(sample){return qualityModelInput(sample).caseKey;}
module.exports={collectCorpus,policyFor,interviewTranscriptInput,readCorpusSnapshot};
if(require.main===module){
 const [folderArg,outputArg,configArg]=process.argv.slice(2),folder=resolveProjectPath(root,folderArg??''),output=resolveProjectPath(root,outputArg??''),config=boundedJson(configArg??'');
 if(fs.existsSync(output))throw Error('Retain every prior output; choose a fresh collector artifact');
 if(process.env.VINTERN_REAL_AI_QUALIFICATION_APPROVED!=='true'||process.env.VINTERN_QUALIFICATION_MAINTENANCE_CONFIRMED!=='true'||process.env.AI_PROVIDER!=='ollama'||process.env.AI_MOCK_ENABLED==='true')throw Error('Inference is prohibited on development; run explicitly on the future isolated Ollama qualification server');
 const {OllamaProvider}=require('../dist/ai/providers/ollama.provider');
 const provider=new OllamaProvider({...config.ollama,pdf:config.ollama?.pdf?{...config.ollama.pdf,storageRoot:root}:undefined,authToken:process.env.OLLAMA_BEARER_TOKEN??''});
 fs.writeFileSync(output,JSON.stringify({status:'NOT VERIFIED',startedAt:new Date().toISOString()}),{flag:'wx',mode:0o600});
 collectCorpus(folder,provider,{...config,checkpoint:report=>fs.writeFileSync(output,JSON.stringify(report,null,2)),signal:AbortSignal.timeout(config.maxDurationMs??60000)}).then(report=>{console.log(JSON.stringify({status:report.status,modelCalls:report.modelCalls,records:report.records.length,independentAcceptance:report.independentAcceptance}));if(report.status==='FAILED'||report.status==='SAFE_STOP')process.exitCode=1;}).catch(error=>{fs.writeFileSync(output,JSON.stringify({status:'FAILED',errorCode:aiErrorCode(error)}));console.error(aiErrorCode(error));process.exitCode=1;});
}
