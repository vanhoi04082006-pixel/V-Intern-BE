import { validateDataset, datasetHash, type CaseResult } from './evaluation';

/** Narrow injectable SDK port: local evaluation never needs account/network. */
export interface ExperimentSink {
  createDataset(name:string,options:{description:string}):Promise<{id:string}>;
  createExamples(options:{datasetId:string;inputs:Record<string,unknown>[];outputs:Record<string,unknown>[]}):Promise<unknown>;
  createRun(run:Record<string,unknown>):Promise<unknown>;
}
export class SafeLangSmithExperiments {
 constructor(private readonly sink:ExperimentSink){}
 async register(raw:unknown,approval:{syntheticUploadApproved:boolean;project:string}){
  if(!approval.syntheticUploadApproved||!/^vintern-(test|staging)-[a-z0-9._-]{1,64}$/.test(approval.project))throw Error('Synthetic dataset upload approval and separated project required.');
  const dataset=validateDataset(raw),hash=datasetHash(dataset);
  if(dataset.cases.some(item=>!/^[a-z0-9._-]{1,80}$/.test(item.path)))throw Error('Only structural feature identifiers may be exported.');
  // Dataset registration exports structural evaluation metadata only, never raw inputs/student material.
  const remote=await this.sink.createDataset(`${dataset.id}-${dataset.version}`,{description:`Synthetic structural fixture registry ${hash}`});
  await this.sink.createExamples({datasetId:remote.id,inputs:dataset.cases.map(c=>({caseId:c.id,path:c.path,datasetHash:hash})),outputs:dataset.cases.map(c=>({labelSource:c.labelSource,semanticGate:c.semanticGate}))});
  return {remoteDatasetId:remote.id,hash};
 }
 async exportComparison(results:CaseResult[],meta:{project:string;datasetHash:string;model:string;promptVersion:string;strategyVersion:string;approved:boolean}){
  if(!meta.approved||!/^vintern-(test|staging)-[a-z0-9._-]{1,64}$/.test(meta.project)||!/^[a-f0-9]{64}$/.test(meta.datasetHash)||results.length>10000)throw Error('Approved safe experiment metadata required.');
  if(!/^(?:gemini-|gpt[-:])[a-z0-9.:-]{1,120}$/.test(meta.model)||![meta.promptVersion,meta.strategyVersion].every(value=>/^[a-z0-9][a-z0-9._-]{0,99}$/.test(value)))throw Error('Approved safe experiment metadata required.');
  for(const result of results){if(!/^[a-z0-9._-]{1,100}$/.test(result.caseId)||result.hardFailures.some(x=>!/^[a-z_]{1,64}$/.test(x)))throw Error('Invalid safe evaluator result.');}
  await this.sink.createRun({name:'vintern-local-evaluation-comparison',run_type:'chain',project_name:meta.project,inputs:{datasetHash:meta.datasetHash},outputs:{cases:results.length,hardFailures:results.reduce((n,r)=>n+r.hardFailures.length,0),semanticGate:'PENDING'},extra:{metadata:{model:meta.model,promptVersion:meta.promptVersion,strategyVersion:meta.strategyVersion}}});
 }
}
