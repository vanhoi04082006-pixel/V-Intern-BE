/* Explicit synthetic-only export. Default prepare mode writes local plans and never loads credentials. */
require('./project-storage.cjs')();
const fs=require('node:fs'),path=require('node:path');
const {loadCorpus}=require('./quality-review.cjs');
const {prepareQualityDataset,registerQualityDataset,publishQualityExperiment}=require('../dist/ai/evaluation/langsmith-quality');
const root=fs.realpathSync(path.resolve(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..')));
function local(value){const full=path.resolve(value??''),rel=path.relative(root,full);if(!rel||rel.startsWith('..')||path.isAbsolute(rel))throw Error('Quality export artifacts must remain under project storage');let cursor=full;while(cursor!==root){if(fs.existsSync(cursor)&&fs.lstatSync(cursor).isSymbolicLink())throw Error('Reparse quality export path');cursor=path.dirname(cursor);}return full;}
function json(file){const full=local(file);if(fs.statSync(full).size>16777216)throw Error('Quality artifact size limit');return JSON.parse(fs.readFileSync(full,'utf8'));}
async function main(){
 const [mode,folderArg,outputArg,configArg]=process.argv.slice(2),folder=local(folderArg),output=local(outputArg),config=json(configArg);
 if(!['prepare','datasets','experiment'].includes(mode)||fs.existsSync(output))throw Error('Use prepare|datasets|experiment corpus fresh-output config.json');
 const {samples,manifest}=loadCorpus(folder),report={status:'NOT VERIFIED',mode,corpusHash:manifest.samplesSha256,remoteCalls:false,results:[]};
 fs.writeFileSync(output,JSON.stringify(report,null,2),{flag:'wx',mode:0o600});
 try{
  if(mode==='prepare'){report.results=['development','acceptance'].map(split=>prepareQualityDataset(samples,{...config,split}));report.status='VERIFIED';report.scope='Offline dataset payload preparation only; no remote integration or AI quality acceptance';}
  else{
   if(process.env.VINTERN_SYNTHETIC_QUALITY_EXPORT_APPROVED!=='true')throw Error('Explicit synthetic export approval required; no automatic cloud activity');
   const {qualityLangsmithClient}=require('../dist/ai/evaluation/langsmith-quality-client'),client=qualityLangsmithClient(process.env.LANGSMITH_API_KEY??'');report.remoteCalls=true;
   if(mode==='datasets')for(const split of ['development','acceptance']){report.results.push(await registerQualityDataset(client,samples,{...config,split,approvedSyntheticUpload:true}));fs.writeFileSync(output,JSON.stringify(report,null,2));}
   else report.results.push(await publishQualityExperiment(client,samples,json(config.observationsFile),{...config,approvedSyntheticUpload:true}));
   report.status='VERIFIED';report.scope='Synthetic remote export only; no model inference or independent semantic acceptance';
  }
 }catch(error){report.status='FAILED';report.error=error.message;if(error.datasetId)report.unconfirmedDataset={id:error.datasetId,name:error.datasetName};if(error.projectName)report.unconfirmedExperiment={id:error.projectId,name:error.projectName,hash:error.experimentHash,runIds:error.runIds};report.recovery='Reconcile destination using dataset name/hash and stable example/run IDs. Never retry an unknown outcome under a new identity.';process.exitCode=1;}
 finally{fs.writeFileSync(output,JSON.stringify(report,null,2));console.log(JSON.stringify({status:report.status,mode:report.mode,remoteCalls:report.remoteCalls}));}
}
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
