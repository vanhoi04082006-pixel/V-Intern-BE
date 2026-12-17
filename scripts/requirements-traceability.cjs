'use strict';
const STATUSES=new Set(['VERIFIED','MOCK VERIFIED','READY FOR PRODUCTION VALIDATION','BLOCKED BY HARDWARE','BLOCKED BY MANUAL STEP','PARTIAL IMPLEMENTATION','NOT IMPLEMENTED','NOT VERIFIED','SAFE_STOP','FAILED']);
const invalid=()=>{throw Error('TRACEABILITY_MATRIX_INVALID_OR_INCOMPLETE');};
function cells(line){
 const output=[];let current='',slashes=0;
 for(const character of line){
  if(character==='|'){
   if(slashes%2)current=current.slice(0,-1)+'|';else{output.push(current.trim());current='';}
   slashes=0;
  }else{current+=character;slashes=character==='\\'?slashes+1:0;}
 }
 output.push(current.trim());
 if(output.shift()!==''||output.pop()!=='')invalid();return output;
}
function parseRequirementsMatrix(source){
 if(typeof source!=='string'||Buffer.byteLength(source)>2097152)invalid();
 const rows=[],seen=new Set(),lines=source.split(/\r?\n/);if(lines.length>10000)invalid();
 for(const raw of lines){
  const line=raw.trim();if(!line.startsWith('|'))continue;if(line.length>32768)invalid();
  const fields=cells(line);if(fields.length!==9||fields.some(value=>!value))invalid();
  if(fields[0]==='ID / prompt'){if(fields[8]!=='Acceptance status')invalid();continue;}
  if(fields.every(value=>/^:?-{3,}:?$/.test(value)))continue;
  const [id,requirement,implementationStatus,sourcePath,testCase,evidenceArtifact,remainingGap,hardwareDependency,acceptanceStatus]=fields;
  const identity=id.split('/')[0].trim();
  if(!/^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/.test(identity)||seen.has(identity)||!STATUSES.has(implementationStatus)||!STATUSES.has(acceptanceStatus))invalid();
  seen.add(identity);rows.push({id,requirement,implementationStatus,source:sourcePath,testCase,actualResult:testCase,evidenceArtifact,remainingGap,hardwareDependency,acceptanceStatus});
  if(rows.length>5000)invalid();
 }
 if(!rows.length)invalid();return rows;
}
module.exports={parseRequirementsMatrix};
