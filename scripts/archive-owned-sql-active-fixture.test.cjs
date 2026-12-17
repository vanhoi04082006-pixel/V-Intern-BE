require('./project-storage.cjs')();
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {candidates}=require('./archive-owned-sql-fixtures.cjs');
const crypto=require('node:crypto');
const root=path.resolve(__dirname,'../..'),directory=fs.mkdtempSync(path.join(root,'.runtime','archive-active-fixture-'));
function fixture(change={}){
 const stamp=Date.now(),database='VIntern_E2E_CI_'+stamp+'_1';
 const report={startedAt:new Date(stamp).toISOString(),completedAt:new Date().toISOString(),status:'FAILED',scope:'Fresh real SQL database per selected isolated suite',suites:[],
  requestedFiles:['code-review-lifecycle.sql-spec.ts'],totalSuites:1,
  activeFixture:{database,file:'code-review-lifecycle.sql-spec.ts',directory:path.join(root,'.runtime/sql',database),stage:'migrating',ownership:'New synthetic fixture allocated by this process'}};
 Object.assign(report.activeFixture,change);const file=path.join(directory,crypto.randomUUID()+'.json');fs.writeFileSync(file,JSON.stringify(report));return {file,database};
}
test('recognizes a completed failed migration fixture even before a test child was dispatched',()=>{
 const f=fixture(),rows=candidates(root,[f.file]);assert.equal(rows.length,1);assert.equal(rows[0].database,f.database);assert.equal(rows[0].reports.length,1);
});
test('refuses primary names, a mismatched allocation path, unowned state and unrelated work identity',()=>{
 for(const change of [{database:'VIntern_M2_BROWSER'},{directory:root},{ownership:'unknown'},{file:'unrelated.sql-spec.ts'},{database:'VIntern_E2E_CI_1_1'}]){
  const f=fixture(change);assert.throws(()=>candidates(root,[f.file]));
 }
});
