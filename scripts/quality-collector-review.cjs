/* Offline review handoff. This prepares unconfirmed rows, never signs a review or promotes labels. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {loadCorpus,worksheet}=require('./quality-review.cjs'),{sampleContentHash}=require('../dist/ai/evaluation/quality-acceptance'),{resolveProjectPath}=require('./project-storage.cjs');
const root=path.resolve(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..')),sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const invalid=()=>{throw Error('QUALITY_REVIEW_COLLECTOR_INVALID');};
function reviewPack(folder,collector){
 const {manifest,samples}=loadCorpus(folder),byId=new Map(samples.map(sample=>[sample.id,sample])),seen=new Set();
 if(!collector||collector.corpusHash!==manifest.samplesSha256||!Array.isArray(collector.records)||collector.records.length<1||collector.records.length>200||Buffer.byteLength(JSON.stringify(collector))>16777216)invalid();
 const items=collector.records.map(record=>{
  const sample=byId.get(record.sampleId),assessment=record.automaticAssessment;
  if(!sample||seen.has(sample.id)||record.sampleHash!==sampleContentHash(sample)||record.labelStatus!==sample.labelStatus||!['MOCK VERIFIED','VERIFIED','FAILED','NOT VERIFIED'].includes(record.status)||!Array.isArray(record.stages)||record.stages.length>64||assessment?.score!==undefined&&assessment.score!==null&&(typeof assessment.score!=='number'||!Number.isFinite(assessment.score)||assessment.score<0||assessment.score>100))invalid();seen.add(sample.id);
  for(const stage of record.stages)if(!stage||!/^[a-f0-9]{64}$/.test(stage.requestHash??'')||typeof stage.agentId!=='string'||typeof stage.promptVersion!=='string'||!['MOCK VERIFIED','VERIFIED','FAILED','NOT VERIFIED'].includes(stage.status))invalid();
  return {sampleId:sample.id,sampleHash:record.sampleHash,kind:sample.kind,split:sample.split,rubricVersion:sample.rubricVersion,verificationStatus:sample.labelStatus,referenceStatus:'Provisional unless separately confirmed by qualified reviewer ledger',expected:structuredClone(sample.expected),aiScore:assessment?.score??null,aiDecision:assessment?.decision??null,collectorStatus:record.status,context:record.inputContext??record.conversationContext??record.coordinationContext??null,outputs:structuredClone(record.stages),conversationOutputs:structuredClone(record.conversationOutputs??[]),coordinationOutput:structuredClone(record.coordinationOutput??null),reviewerRole:sample.input.reviewerRole??null,reviewer:null,reviewedAt:null,reviewerScore:null,verdict:'needs_evidence',feedback:'',reviewInstructions:'Read the immutable corpus item and full source evidence. Confirm or dispute the provisional references before acceptance; review outputs as untrusted text. Record confirmed human review through the existing append-only reviewer ledger.'};
 });
 const observations=items.map(item=>({sampleId:item.sampleId,score:item.aiScore}));
 return {summary:{status:'AI_ASSISTED',collectorStatus:collector.status,simulated:collector.simulated===true,corpusHash:manifest.samplesSha256,sampleCount:items.length,corpusSampleCount:samples.length,humanReviewed:0,independentVerified:0,approved:0,independentAcceptance:'BLOCKED BY MANUAL STEP',warning:'Mock outputs verify contracts only. Scores, findings, relevance, fairness, OCR and independent AI quality acceptance are unverified; no reviewer confirmation is created by this handoff.'},items,worksheet:worksheet(folder,observations)};
}
function writeReviewPack(folder,collectorFile,outputDirectory){
 folder=resolveProjectPath(root,folder);collectorFile=resolveProjectPath(root,collectorFile);outputDirectory=resolveProjectPath(root,outputDirectory);
 const stat=fs.statSync(collectorFile);if(!stat.isFile()||stat.size>16777216)invalid();const bytes=fs.readFileSync(collectorFile),pack=reviewPack(folder,JSON.parse(bytes));
 if(fs.existsSync(outputDirectory))throw Error('Use a fresh review directory; preserve prior reviewer work');fs.mkdirSync(outputDirectory);
 const files=[{path:'review-items.json',content:JSON.stringify({summary:pack.summary,items:pack.items},null,2)},{path:'review.csv',content:pack.worksheet}],entries=[];
 for(const file of files){const target=resolveProjectPath(root,path.join(outputDirectory,file.path));fs.writeFileSync(target,file.content,{flag:'wx',mode:0o600});entries.push({path:file.path,bytes:Buffer.byteLength(file.content),sha256:sha(file.content)});}
 const manifest={schemaVersion:1,status:'AI_ASSISTED',createdAt:new Date().toISOString(),corpusHash:pack.summary.corpusHash,collectorSha256:sha(bytes),files:entries,summary:pack.summary};fs.writeFileSync(path.join(outputDirectory,'manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx',mode:0o600});return manifest;
}
module.exports={reviewPack,writeReviewPack};
if(require.main===module){require('./project-storage.cjs')();const [folder,collector,output]=process.argv.slice(2);if(!folder||!collector||!output)throw Error('Use <project-local corpus> <collector.json> <fresh review directory>');const manifest=writeReviewPack(folder,collector,output);console.log(JSON.stringify({status:manifest.status,samples:manifest.summary.sampleCount,humanReviewed:0,independentAcceptance:manifest.summary.independentAcceptance}));}
