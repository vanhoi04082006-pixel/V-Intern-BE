/* Same emitted browser bodies and installed Jest expect matchers; no source rewriting. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),native=require('node:test');
const root=fs.realpathSync(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..')),{resolveProjectPath:local}=require('./project-storage.cjs');
const file=local(root,process.env.LOCAL_AI_E2E_BROWSER_COMPILED_MANIFEST??'');if(fs.statSync(file).size>4194304)throw Error('Bounded pinned browser manifest required');
const bytes=fs.readFileSync(file),sha=crypto.createHash('sha256').update(bytes).digest('hex');if(sha!==process.env.LOCAL_AI_E2E_BROWSER_COMPILED_SHA256)throw Error('Changed browser manifest');
const manifest=JSON.parse(bytes.toString('utf8')),testFile=local(root,manifest.testFile);
if(manifest.status!=='VERIFIED'||testFile!==path.join(manifest.directory,'test','cv-monitor-browser.sql-spec.js')||!Array.isArray(manifest.cases)||manifest.cases.length!==7)throw Error('Only the original seven-case compiled browser fixture is allowed');
if(!/^VIntern_E2E_CI_\d+_\d+$/.test(process.env.E2E_DB_NAME??'')||process.env.DB_NAME!==process.env.E2E_DB_NAME)throw Error('Matching isolated database identity required');
const timeout=value=>{if(!Number.isSafeInteger(value)||value<1||value>300000)throw Error('Original bounded timeout required');return value;};
global.expect=require('expect').expect;
global.describe=(name,body)=>native.describe(name,{concurrency:false},body);
global.beforeAll=(body,ms=5000)=>native.before(body,{timeout:timeout(ms)});
global.afterAll=(body,ms=5000)=>native.after(body,{timeout:timeout(ms)});
global.it=(name,body,ms=5000)=>{if(!manifest.cases.includes(name))throw Error('Unexpected native browser case');return native.it(name,{concurrency:false,timeout:timeout(ms)},async()=>{try{await body();}finally{if(typeof global.gc==='function')global.gc();}});};
require(path.join(manifest.directory,'test','e2e-setup.js'));
global.expect.setState({testPath:path.resolve(__dirname,'../test/cv-monitor-browser.sql-spec.ts')});
require(path.join(manifest.directory,'test','e2e-ai-throttle-setup.js'));
require(testFile);
