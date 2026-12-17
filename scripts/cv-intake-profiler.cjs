/* Qualification-only method timing. Captures no arguments, results, errors or domain identifiers. */
const {AsyncLocalStorage}=require('node:async_hooks');
const STAGES=['intake.total','database.query','parser.extract','storage.save','storage.remove','database.transaction','mail.enqueue'];
function createIntakeProfiler({maximumSamplesPerStage=20000}={}){
 if(!Number.isSafeInteger(maximumSamplesPerStage)||maximumSamplesPerStage<1||maximumSamplesPerStage>20000)throw Error('Bounded stage sample limit required');
 const context=new AsyncLocalStorage(),stages=new Map(),attachments=[];
 async function measure(stage,work){
  if(!STAGES.includes(stage)||typeof work!=='function')throw Error('Known intake stage and callable required');
  const began=performance.now();let success=false;
  try{const value=await work();success=true;return value;}
  finally{
   const elapsed=performance.now()-began,row=stages.get(stage)??{count:0,successes:0,failures:0,totalMs:0,minimumMs:null,maximumMs:null,samples:[]};
   row.count++;row[success?'successes':'failures']++;row.totalMs+=elapsed;row.minimumMs=Math.min(row.minimumMs??Infinity,elapsed);row.maximumMs=Math.max(row.maximumMs??0,elapsed);
   if(row.samples.length<maximumSamplesPerStage)row.samples.push(elapsed);stages.set(stage,row);
  }
 }
 function attach(target,key,stage){
  if(!STAGES.includes(stage)||!target||typeof target[key]!=='function'||attachments.some(item=>item.target===target&&item.key===key))throw Error('Unique known asynchronous stage method required');
  const original=target[key],wrapper=function(...args){if(!context.getStore())return original.apply(this,args);return measure(stage,()=>original.apply(this,args));};
  target[key]=wrapper;attachments.push({target,key,original,wrapper});
 }
 return {
  attach,
  run:work=>context.run(true,()=>measure('intake.total',work)),
  snapshot(){
   const output={schemaVersion:2,scope:'Measured wall time inside synthetic intake only. Stages overlap: transaction includes enqueue and transaction-bound DataSource queries; do not add stage totals. Parser includes its queue and process startup.',maximumSamplesPerStage,stages:{}};
   for(const [name,row]of stages){const sorted=[...row.samples].sort((a,b)=>a-b),percentile=p=>sorted.length?sorted[Math.max(0,Math.ceil(sorted.length*p)-1)]:null;
    output.stages[name]={count:row.count,successes:row.successes,failures:row.failures,totalMs:row.totalMs,minimumMs:row.minimumMs,maximumMs:row.maximumMs,retainedSamples:sorted.length,droppedSamples:row.count-sorted.length,percentileScope:row.count===sorted.length?'all measured stage calls':'first bounded samples; whole-run percentiles NOT VERIFIED',p50Ms:percentile(.5),p95Ms:percentile(.95),p99Ms:percentile(.99)};
   }
   for(const name of STAGES)output.stages[name]??={count:0,successes:0,failures:0,totalMs:0,minimumMs:null,maximumMs:null,retainedSamples:0,droppedSamples:0,percentileScope:'no stage calls observed',p50Ms:null,p95Ms:null,p99Ms:null};
   return output;
  },
  restore(){let ownerChanged=false;for(const item of attachments.splice(0).reverse()){if(item.target[item.key]!==item.wrapper){ownerChanged=true;continue;}item.target[item.key]=item.original;}if(ownerChanged)throw Error('Stage wrapper changed; refusing to overwrite another owner');},
 };
}
module.exports={createIntakeProfiler,STAGES};
