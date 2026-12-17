const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {parseRequirementsMatrix}=require('./requirements-traceability.cjs');
const header='| ID / prompt | Requirement | Implementation status | Source | Test / actual result | Evidence | Remaining gap | Hardware dependency | Acceptance status |\n|---|---|---|---|---|---|---|---|---|';
const row=(id='QA-CUSTOM-01',status='VERIFIED')=>`| ${id} / §12 | Exact requirement | ${status} | source.cjs | Actual bounded PASS | receipt.json | Larger scope pending | Server later | ${status} |`;
test('includes QA and future requirement prefixes instead of silently dropping them',()=>{
 const result=parseRequirementsMatrix(header+'\n'+row()+'\n'+row('FUTURE-PIPELINE-02','NOT IMPLEMENTED'));
 assert.equal(result.length,2);assert.equal(result[0].id,'QA-CUSTOM-01 / §12');assert.equal(result[1].implementationStatus,'NOT IMPLEMENTED');assert.equal(result[0].actualResult,'Actual bounded PASS');
});
test('exports every current repository requirement including the three previously omitted QA IDs',()=>{
 const source=fs.readFileSync(path.resolve(__dirname,'../docs/development-qualification/REQUIREMENTS_TRACEABILITY_MATRIX.md'),'utf8'),rows=parseRequirementsMatrix(source);
 for(const id of ['QA-EVIDENCE-PENDING-02','QA-BROWSER-SOURCE-03','QA-HTTP-CV-UPLOAD-13'])assert.ok(rows.some(row=>row.id.startsWith(id+' /')));
 const dataLines=source.split(/\r?\n/).filter(line=>/^\| [A-Z][A-Z0-9]*-/.test(line));assert.equal(rows.length,dataLines.length);
});
test('refuses malformed columns, missing fields, unknown statuses and duplicate requirement IDs',()=>{
 for(const body of [row().replace('| source.cjs |','| |'),row().replace('| source.cjs |','| source.cjs | accidental column |'),row().replace('VERIFIED','MOSTLY DONE'),row()+'\n'+row().replace(' / §12',' / §13'),'| malformed | row |'])assert.throws(()=>parseRequirementsMatrix(header+'\n'+body),/TRACEABILITY/);
});
test('preserves escaped pipes inside evidence cells without shifting acceptance columns',()=>{
 const value=parseRequirementsMatrix(header+'\n'+row().replace('source.cjs','source\\|component.cjs'))[0];
 assert.equal(value.source,'source|component.cjs');assert.equal(value.acceptanceStatus,'VERIFIED');
});
test('bounds document size and rejects an empty table instead of reporting zero complete requirements',()=>{
 assert.throws(()=>parseRequirementsMatrix(header),/TRACEABILITY/);assert.throws(()=>parseRequirementsMatrix('x'.repeat(2097153)),/TRACEABILITY/);assert.throws(()=>parseRequirementsMatrix(null),/TRACEABILITY/);
});
