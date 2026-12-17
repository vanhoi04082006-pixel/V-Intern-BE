require('./project-storage.cjs')();
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {planRelease,createRelease,verifyRelease}=require('./release-package.cjs'),root=path.resolve(__dirname,'../..');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function fixture(){
 const directory=fs.mkdtempSync(path.join(root,'.runtime','package-fixture-'));
 const put=(name,value)=>{const file=path.join(directory,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,value);return file;};
 put('be/dist/main.js','/* synthetic compiled API, never executed */');put('be/package.json',JSON.stringify({name:'fixture',version:'1',dependencies:{'production-dependency':'1'}}));
 put('be/scripts/extract-cv.cjs','/* synthetic CV parser entry, never executed */');
 put('be/package-lock.json',JSON.stringify({lockfileVersion:3,packages:{'':{},'node_modules/production-dependency':{version:'1'},'node_modules/dev-only':{version:'1',dev:true}}}));
 put('be/node_modules/production-dependency/index.js','module.exports = {}');put('be/node_modules/dev-only/index.js','DEV_ONLY_CANARY');
 put('web/server.js','/* synthetic standalone server, never executed */');put('web/.next/required-server-files.json',JSON.stringify({config:{distDir:'.next'}}));put('web/.env','SECRET_MUST_NOT_PACKAGE');put('web/node_modules/next/index.js','module.exports = {}');
 put('static/chunk.js','/* synthetic client static */');put('public/brand.svg','<svg/>');
 const config={releaseId:'fixture-release',backendRevision:'a'.repeat(40),frontendRevision:'b'.repeat(40),buildTimeApiBaseUrl:'https://fixture.invalid/api/v1',backend:path.join(directory,'be'),frontendStandalone:path.join(directory,'web'),frontendEntry:'server.js',frontendStatic:path.join(directory,'static'),frontendPublic:path.join(directory,'public'),output:path.join(directory,'release'),maxBytes:1048576};
 return {directory,config};
}
test('packages portable API production dependencies and standalone assets with exact hashes; excludes traced env and dev dependencies',()=>{
 const f=fixture(),plan=planRelease(root,f.config);assert.ok(plan.files.some(row=>row.path==='web/.next/static/chunk.js'));assert.ok(!JSON.stringify(plan).includes('SECRET_MUST_NOT_PACKAGE'));
 const result=createRelease(root,f.config),verified=verifyRelease(root,{directory:f.config.output,expectedManifestHash:result.manifestSha256});assert.equal(verified.status,'VERIFIED');assert.equal(verified.productionAcceptance,'NOT VERIFIED');
 const manifest=JSON.parse(fs.readFileSync(path.join(f.config.output,'release-package.json')));assert.equal(manifest.buildTimeApiBaseUrl,f.config.buildTimeApiBaseUrl);assert.ok(!manifest.files.some(row=>row.path.includes('dev-only')||row.path.includes('.env')));assert.ok(!JSON.stringify(manifest).includes(f.directory));
 assert.ok(manifest.files.some(row=>row.path==='deploy/windows/ollama-service.template'));
 assert.ok(manifest.files.some(row=>row.path==='deploy/windows/interview-speech.template'));
 assert.ok(manifest.files.some(row=>row.path==='deploy/windows/INTERVIEW-SPEECH.md'));
 assert.match(fs.readFileSync(path.join(f.config.output,'deploy/windows/interview-speech.template'),'utf8'),/^INTERVIEW_MEETING_ENABLED=false$/m);
 assert.ok(manifest.files.some(row=>row.path==='api/scripts/extract-cv.cjs'));
 assert.ok(manifest.files.some(row=>row.path==='scripts/backup-job.cjs'));
 assert.ok(manifest.files.some(row=>row.path==='scripts/backup-monitor.cjs'));
 assert.ok(manifest.files.some(row=>row.path==='scripts/backup-schedule.cjs'));
 assert.ok(manifest.files.some(row=>row.path==='deploy/windows/SqlBackupBudget.psm1'));
 assert.ok(manifest.files.some(row=>row.path==='scripts/backup-sql-job.cjs'));
 assert.ok(manifest.files.some(row=>row.path==='scripts/backup-sql-process.cjs'));
 assert.ok(manifest.files.some(row=>row.path==='scripts/backup-sql-readiness.cjs'));
 assert.ok(manifest.files.some(row=>row.path==='scripts/backup-sql-reconcile.cjs'));
 for(const file of ['backup-envelope.cjs','backup-offhost.cjs','backup-offhost-worker.cjs','backup-cv-consistency.cjs'])assert.ok(manifest.files.some(row=>row.path==='scripts/'+file));
 assert.ok(manifest.files.some(row=>row.path==='deploy/windows/Install-VInternBackupSchedule.ps1'));assert.ok(manifest.files.some(row=>row.path==='deploy/windows/Read-VInternRestoreCvReferences.ps1'));
 assert.throws(()=>createRelease(root,f.config),/Fresh release output/);
});
test('detects changed artifacts, injected files and untrusted manifest hashes',()=>{
 const f=fixture(),result=createRelease(root,f.config),verify=()=>verifyRelease(root,{directory:f.config.output,expectedManifestHash:result.manifestSha256});
 const artifact=path.join(f.config.output,'api/dist/main.js'),before=fs.readFileSync(artifact);fs.appendFileSync(artifact,'altered');assert.throws(verify,/integrity/);fs.writeFileSync(artifact,before);
 fs.writeFileSync(path.join(f.config.output,'.env'),'injected');assert.throws(verify,/unlisted/);
 assert.throws(()=>verifyRelease(root,{directory:f.config.output,expectedManifestHash:'0'.repeat(64)}),/Trusted package manifest/);
});
test('rejects missing standalone output, public API mismatch, unsafe paths and budget exhaustion before copying',()=>{
 const f=fixture();for(const changed of [{frontendEntry:'../server.js'},{buildTimeApiBaseUrl:'http://fixture.invalid/api/v1'},{maxBytes:1},{output:root},{frontendStandalone:path.join(f.directory,'missing')}])assert.throws(()=>planRelease(root,{...f.config,...changed}));
 assert.equal(fs.existsSync(f.config.output),false);
});
test('refuses reparse traversal and never copies a hidden standalone private configuration',()=>{
 const f=fixture(),other=path.join(f.directory,'other');fs.mkdirSync(other);fs.writeFileSync(path.join(other,'private.txt'),'PRIVATE_REPARSE_CANARY');
 fs.symlinkSync(other,path.join(f.directory,'web','redirect'),'junction');assert.throws(()=>planRelease(root,f.config),/Reparse/);assert.equal(fs.existsSync(f.config.output),false);
});
