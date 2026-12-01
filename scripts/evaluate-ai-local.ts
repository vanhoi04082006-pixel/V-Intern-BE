import { AI_GOLDEN_DATASET } from '../src/ai/evaluation/golden-dataset';
import { runDeterministicEvaluation } from '../src/ai/evaluation/evaluation';
const result=runDeterministicEvaluation(AI_GOLDEN_DATASET);
process.stdout.write(JSON.stringify(result,null,2)+'\n');
if(result.deterministicGate!=='PASS')process.exitCode=1;
