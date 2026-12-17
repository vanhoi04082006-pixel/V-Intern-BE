/* Local review worksheet and append-only reviewer event ledger. No provider/network calls. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {resolveProjectPath}=require('./project-storage.cjs'),storageRoot=path.resolve(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..'));
const {qualitySampleSchema,sampleContentHash,applyQualityReview,qualityMetrics,qualityHash,reviewEventSchema}=require('../dist/ai/evaluation/quality-acceptance');
function read(file){file=resolveProjectPath(storageRoot,file);if(!fs.statSync(file).isFile()||fs.statSync(file).size>16777216)throw Error('Bounded regular review artifact required');return fs.readFileSync(file,'utf8');}
const digest=file=>crypto.createHash('sha256').update(read(file)).digest('hex');
function loadCorpus(folder){
 const manifest=JSON.parse(read(path.join(folder,'manifest.json')));
 if(manifest.schemaVersion!==1||digest(path.join(folder,'samples.json'))!==manifest.samplesSha256||digest(path.join(folder,'manifest.json'))!==read(path.join(folder,'manifest.sha256')).trim())throw Error('Immutable corpus integrity mismatch');
 const samples=JSON.parse(read(path.join(folder,'samples.json'))).map(s=>qualitySampleSchema.parse(s));if(!samples.length||samples.length>10000||new Set(samples.map(s=>s.id)).size!==samples.length)throw Error('Unique bounded nonempty corpus required');return {manifest,samples};
}
const cell=value=>{let text=String(value??'');if(/^[\s\u0000-\u001f]*[=+@-]/.test(text))text="'"+text;return '"'+text.replaceAll('"','""')+'"';};
function displayContent(sample){
 if(sample.kind==='cv')return sample.input.documentPath+'\n'+sample.input.sections.map(s=>s.heading+': '+s.text).join('\n');
 if(sample.kind==='interview')return sample.input.turns.map(t=>t.speaker+': '+t.text).join('\n');
 if(sample.kind==='code')return sample.input.fixtureDirectory+'/changes.diff\nCommit SHA: '+sample.input.commitSha+'\n'+sample.input.requirements;
 return sample.input.agent+'\n'+sample.input.context+'\n'+sample.input.prompt;
}
function worksheet(folder,observations=[]){
 const {samples}=loadCorpus(folder),byId=new Map(observations.map(o=>[o.sampleId,o]));
 const rows=[['Sample ID','Nội dung','Rubric','Expected score','AI score','Evidence','Reviewer score','Verdict','Feedback','Verification status','Reviewer role','Split','Sample hash','Expected range','Expected outcome','Expected findings']];
 for(const sample of samples){const o=byId.get(sample.id);rows.push([sample.id,displayContent(sample),sample.rubricVersion,sample.expected.score,o?.score??'',sample.expected.evidence.join('\n'),'','','',sample.labelStatus,sample.input.reviewerRole??'',sample.split,sampleContentHash(sample),JSON.stringify(sample.expected.scoreRange),sample.expected.decision,sample.expected.findings.map(f=>f.severity+' '+f.file+':'+f.line+' '+f.reason).join('\n')]);}
 return '\uFEFF'+rows.map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n';
}
function reviewTemplate(folder,id){
 const {samples}=loadCorpus(folder),sample=samples.find(s=>s.id===id);if(!sample)throw Error('Unknown review sample');
 return {sampleId:sample.id,sampleHash:sampleContentHash(sample),rubricVersion:sample.rubricVersion,previousStatus:sample.labelStatus,status:'HUMAN_REVIEWED',reviewer:'',reviewerRole:sample.input.reviewerRole??'',reviewedAt:'',evidence:[],reason:'',reviewerScore:null,verdict:'needs_evidence',independent:false,acknowledgeHumanReview:false};
}
function appendReview(folder,ledger,event){
 folder=resolveProjectPath(storageRoot,folder);ledger=resolveProjectPath(storageRoot,ledger);resolveProjectPath(storageRoot,ledger+'.lock');
 event=reviewEventSchema.parse(event);
 const lock=ledger+'.lock',lockFd=fs.openSync(lock,'wx',0o600);
 try{
  const {samples}=loadCorpus(folder),sample=samples.find(s=>s.id===event.sampleId);if(!sample)throw Error('Unknown sample');
  const prior=fs.existsSync(ledger)?read(ledger).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)):[],events=prior.filter(e=>e.sampleId===sample.id);
  if(events.some(prior=>qualityHash(prior)===qualityHash(event)))return {sampleId:sample.id,status:event.status,events:events.length,replayed:true};
  const reviewed=applyQualityReview(sample,events,event),line=JSON.stringify(reviewed.at(-1))+'\n',fd=fs.openSync(ledger,'a',0o600);
  try{fs.writeFileSync(fd,line);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  return {sampleId:sample.id,status:reviewed.at(-1).status,events:reviewed.length,replayed:false};
 }finally{fs.closeSync(lockFd);fs.unlinkSync(lock);}
}
function report(folder,observations,ledger){const {samples}=loadCorpus(folder),events=ledger&&fs.existsSync(ledger)?read(ledger).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)):[],reviews=Object.create(null);for(const e of events){if(!samples.some(s=>s.id===e.sampleId))throw Error('Unknown sample in review ledger');(reviews[e.sampleId]??=[]).push(e);}return qualityMetrics(samples,observations,reviews);}
module.exports={loadCorpus,worksheet,reviewTemplate,appendReview,report};
if(require.main===module){require('./project-storage.cjs')();const root=fs.realpathSync(path.resolve(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..')));function local(value){const full=path.resolve(value??''),relative=path.relative(root,full);if(!relative||relative.startsWith('..')||path.isAbsolute(relative))throw Error('Review artifacts must remain inside project storage');let cursor=full;while(cursor!==root){if(fs.existsSync(cursor)&&fs.lstatSync(cursor).isSymbolicLink())throw Error('Reparse review path forbidden');cursor=path.dirname(cursor);}return full;}const mode=process.argv[2],folder=local(process.argv[3]),target=local(process.argv[4]);
 if(mode==='worksheet'){if(fs.existsSync(target))throw Error('Do not overwrite a reviewer worksheet');fs.writeFileSync(target,worksheet(folder),{flag:'wx',mode:0o600});console.log(JSON.stringify({status:'AI_ASSISTED',path:target}));}
 else if(mode==='template'){fs.writeFileSync(target,JSON.stringify(reviewTemplate(folder,process.argv[5]),null,2),{flag:'wx',mode:0o600});console.log(JSON.stringify({status:'DRAFT',humanConfirmationRecorded:false}));}
 else if(mode==='record'){const event=JSON.parse(read(local(process.argv[5])));console.log(JSON.stringify(appendReview(folder,target,event)));}
 else if(mode==='report'){const observations=JSON.parse(read(local(process.argv[5]))),result=report(folder,observations,process.argv[6]?local(process.argv[6]):undefined);if(fs.existsSync(target))throw Error('Keep earlier evaluation results');fs.writeFileSync(target,JSON.stringify(result,null,2),{flag:'wx',mode:0o600});console.log(JSON.stringify({status:result.status,independentAcceptance:result.independentAcceptance,samples:result.sampleCount}));}
 else throw Error('Use worksheet|template|record|report with project-local corpus/output paths');
}
