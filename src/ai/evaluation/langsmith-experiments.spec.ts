import { SafeLangSmithExperiments, type ExperimentSink } from './langsmith-experiments';
import { AI_GOLDEN_DATASET } from './golden-dataset';

describe('safe optional LangSmith experiment metadata', () => {
  const setup=()=>{const sink={createDataset:jest.fn().mockResolvedValue({id:'synthetic-remote-id'}),createExamples:jest.fn().mockResolvedValue(undefined),createRun:jest.fn().mockResolvedValue(undefined)};return{sink,experiments:new SafeLangSmithExperiments(sink as ExperimentSink)};};
  it('exports only explicitly approved structural synthetic fixture metadata',async()=>{
    const {sink,experiments}=setup();
    await experiments.register(AI_GOLDEN_DATASET,{syntheticUploadApproved:true,project:'vintern-test-eval'});
    const examples=JSON.stringify(sink.createExamples.mock.calls);
    expect(examples).toContain('caseId');expect(examples).not.toContain('SYNTHETIC_SECRET_CANARY');expect(examples).not.toContain('allowedFacts');
  });
  it('fails before any upload for production, missing approval or a private path',async()=>{
    const {sink,experiments}=setup();
    await expect(experiments.register(AI_GOLDEN_DATASET,{syntheticUploadApproved:false,project:'vintern-test-eval'})).rejects.toThrow();
    await expect(experiments.register(AI_GOLDEN_DATASET,{syntheticUploadApproved:true,project:'vintern-prod-eval'})).rejects.toThrow();
    const raw={...AI_GOLDEN_DATASET,cases:[{...AI_GOLDEN_DATASET.cases[0],path:'PRIVATE-CANARY@example.test'}]};
    await expect(experiments.register(raw,{syntheticUploadApproved:true,project:'vintern-test-eval'})).rejects.toThrow();
    expect(sink.createDataset).not.toHaveBeenCalled();
  });
  it('rejects arbitrary model/version values before exporting a comparison',async()=>{
    const {sink,experiments}=setup();
    const meta={project:'vintern-test-eval',datasetHash:'a'.repeat(64),model:'gpt-5-mini',promptVersion:'cv-analysis-v3',strategyVersion:'structured-v1',approved:true};
    await expect(experiments.exportComparison([],{...meta,promptVersion:'PRIVATE-CANARY@example.test'})).rejects.toThrow();
    await expect(experiments.exportComparison([],{...meta,model:'PRIVATE-CANARY'})).rejects.toThrow();
    expect(sink.createRun).not.toHaveBeenCalled();
    await experiments.exportComparison([],meta);expect(sink.createRun).toHaveBeenCalledTimes(1);
  });
});
