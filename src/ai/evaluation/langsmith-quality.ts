import type { Client } from 'langsmith';
import { qualitySampleSchema,sampleContentHash,qualityHash,qualityModelInput,qualityObservationSchema,qualityMetrics,type QualityObservation,type QualitySample,QUALITY_TARGETS } from './quality-acceptance';

export interface QualityDatasetSink {
 createDataset(name:string,options:{description:string}):Promise<{id:string}>;
 createExamples(options:{datasetId:string;inputs:Record<string,unknown>[];referenceOutputs:Record<string,unknown>[];exampleIds:string[];metadata?:Record<string,unknown>[]}):Promise<unknown>;
}
type DatasetOptions={project:string;version:string;split:'development'|'acceptance'};
const stableId=(value:unknown)=>{const hash=qualityHash(value);return `${hash.slice(0,8)}-${hash.slice(8,12)}-5${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;};
const validId=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
/** Offline preparation never creates a network client or performs inference. */
export function prepareQualityDataset(raw:QualitySample[],options:DatasetOptions){
 if(!/^vintern-(test|staging)-[a-z0-9._-]{1,64}$/.test(options.project)||!/^[a-z0-9._-]{1,64}$/.test(options.version))throw Error('Isolated quality project and version required');
 const samples=raw.map(s=>qualitySampleSchema.parse(s)).filter(s=>s.split===options.split);
 if(!samples.length||new Set(samples.map(s=>s.id)).size!==samples.length)throw Error('Unique nonempty split required');
 if(samples.length>300)throw Error('Bounded quality export supports at most 300 examples per split');
 if(samples.some(s=>s.classification!=='synthetic'))throw Error('Real personal/private source data are prohibited');
 if(samples.some(s=>!['DRAFT','AI_ASSISTED','DETERMINISTIC_VERIFIED'].includes(s.labelStatus)))throw Error('Reviewed labels require the separate validated review ledger, not a label flag in source data');
 const inputs=samples.map(s=>({caseKey:qualityModelInput(s).caseKey,kind:s.kind,roleCode:s.roleCode,content:qualityModelInput(s)})),outputs=samples.map(s=>({sampleId:s.id,reference:s.expected,rubricVersion:s.rubricVersion,labelStatus:s.labelStatus,semanticAcceptance:'PENDING',sampleHash:sampleContentHash(s)}));
 if(Buffer.byteLength(JSON.stringify({inputs,outputs}))>2097152)throw Error('Synthetic evaluation upload size limit');
 const hash=qualityHash(samples.map(s=>({id:s.id,hash:sampleContentHash(s)}))),name=`vintern-quality-${options.project}-${options.version}-${options.split}-${hash.slice(0,12)}`;
 const exampleIds=samples.map(s=>stableId({dataset:hash,project:options.project,version:options.version,split:options.split,sample:sampleContentHash(s)}));
 return {name,datasetHash:hash,split:options.split,description:`Synthetic V-INTERN quality corpus; immutable split ${options.split}; provisional labels. Hash ${hash}; project ${options.project}`,inputs,referenceOutputs:outputs,exampleIds,metadata:samples.map(s=>({sampleId:s.id,split:s.split,sampleHash:sampleContentHash(s),rubricVersion:s.rubricVersion,labelStatus:s.labelStatus})),qualityTargets:QUALITY_TARGETS,independentQualityVerified:false};
}
/** Opt-in export only. Ambiguous remote outcomes require reconciliation, never new dataset names/retries. */
export async function registerQualityDataset(sink:QualityDatasetSink,raw:QualitySample[],options:DatasetOptions&{approvedSyntheticUpload:boolean}){
 if(!options.approvedSyntheticUpload)throw Error('Explicit approved synthetic upload required');
 const plan=prepareQualityDataset(raw,options),datasetId=(await sink.createDataset(plan.name,{description:plan.description})).id;
 if(!validId(datasetId))throw Error('QUALITY_EXPORT_DESTINATION_INVALID');
 try{await sink.createExamples({datasetId,inputs:plan.inputs,referenceOutputs:plan.referenceOutputs,exampleIds:plan.exampleIds,metadata:plan.metadata});}
 catch{throw Object.assign(Error('QUALITY_EXAMPLES_OUTCOME_UNCONFIRMED'),{datasetId,datasetName:plan.name});}
 return {datasetId,datasetHash:plan.datasetHash,split:options.split,samples:plan.inputs.length,examples:plan.metadata.map((metadata,index)=>({sampleId:metadata.sampleId,id:plan.exampleIds[index]})),qualityTargets:QUALITY_TARGETS,independentQualityVerified:false};
}

type ExperimentSink=Pick<Client,'readDataset'|'createProject'|'createRun'|'createFeedback'>;
/** Publishes measured evaluation summaries, not invented LLM traces or independent human judgements. */
export async function publishQualityExperiment(sink:ExperimentSink,samples:QualitySample[],raw:QualityObservation[],options:{approvedSyntheticUpload:boolean;project:string;version:string;split:'development'|'acceptance';datasetId:string;startedAt:string;completedAt:string}){
 if(!options.approvedSyntheticUpload||!/^vintern-(test|staging)-[a-z0-9._-]{1,64}$/.test(options.project)||!Number.isFinite(Date.parse(options.startedAt))||!Number.isFinite(Date.parse(options.completedAt))||Date.parse(options.completedAt)<Date.parse(options.startedAt)||!/^[a-f0-9-]{36}$/i.test(options.datasetId))throw Error('Explicit isolated experiment export with observed timestamps/dataset required');
 const plan=prepareQualityDataset(samples,options),selected=samples.filter(s=>s.split===options.split),observations=raw.map(o=>qualityObservationSchema.parse(o)),report=qualityMetrics(selected,observations);
 if(!observations.length)throw Error('No measured model outputs; do not fabricate an experiment');
 const remote=await sink.readDataset({datasetId:options.datasetId});
 if(remote.name!==plan.name||!remote.description?.includes(plan.datasetHash))throw Error('Remote dataset does not match the immutable version/split/hash');
 const experimentHash=qualityHash({dataset:plan.datasetHash,version:options.version,outputs:observations}),projectName=`${options.project}-${options.split}-${experimentHash.slice(0,12)}`;
 const runIds:Record<string,string>={};
 let projectId:string|undefined;
 try{
 const project=await sink.createProject({projectName,referenceDatasetId:options.datasetId,upsert:false,description:'Synthetic evaluation summary; independent human acceptance remains pending',metadata:{datasetHash:plan.datasetHash,experimentHash,split:options.split,qualityStatus:report.status}});
 if(!validId(project.id))throw Error('QUALITY_EXPORT_DESTINATION_INVALID');projectId=project.id;
 for(const observation of observations){
  const index=selected.findIndex(s=>s.id===observation.sampleId),id=stableId({experimentHash,sample:observation.sampleHash});runIds[observation.sampleId]=id;
  await sink.createRun({id,name:'vintern-quality-evaluation-summary',run_type:'chain',project_name:projectName,reference_example_id:plan.exampleIds[index],start_time:options.startedAt,end_time:options.completedAt,inputs:{sampleId:observation.sampleId,sampleHash:observation.sampleHash},outputs:{...observation},extra:{metadata:{model:observation.model,promptVersion:observation.promptVersion,scope:'Measured evaluation summary; not a model inference span',labelStatus:selected[index].labelStatus}}});
  await sink.createFeedback({runId:id,sessionId:project.id,key:'structured_output_valid',score:observation.structuredValid?1:0,comment:'Deterministic schema result; does not establish semantic quality'});
 }
 return {projectId:project.id,projectName,experimentHash,runIds,report,independentQualityVerified:false};
 }catch{throw Object.assign(Error('QUALITY_EXPERIMENT_OUTCOME_UNCONFIRMED'),{projectId,projectName,experimentHash,runIds});}
}
