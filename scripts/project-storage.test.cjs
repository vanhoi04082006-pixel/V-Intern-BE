const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const {resolveProjectPath}=require('./project-storage.cjs'),root=path.resolve(__dirname,'../..');
test('Windows root casing cannot make boundary traversal loop indefinitely',()=>{
 const folder=fs.mkdtempSync(path.join(root,'.runtime/storage-case-')),file=path.join(folder,'artifact.json'),alias=process.platform==='win32'?file.toLowerCase():file;
 const code="const [root,file,moduleFile]=process.argv.slice(1);const value=require(moduleFile).resolveProjectPath(root,file);process.stdout.write(value);";
 const output=execFileSync(process.execPath,['-e',code,root,alias,path.join(__dirname,'project-storage.cjs')],{encoding:'utf8',windowsHide:true,timeout:1500,maxBuffer:4096});assert.equal(path.relative(folder,output).toLowerCase(),'artifact.json');
});
test('root itself, sibling traversal and absolute external paths remain forbidden',()=>{
 for(const value of [root,path.resolve(root,'..','outside'),path.parse(root).root])assert.throws(()=>resolveProjectPath(root,value),/inside project/);
 const folder=fs.mkdtempSync(path.join(root,'.runtime/storage-valid-'));assert.equal(resolveProjectPath(root,path.join(folder,'new','file')),path.join(folder,'new','file'));
});
test('project activation propagates storage authority and PowerShell analysis cache to children',()=>{
 const before={root:process.env.PROJECT_STORAGE_ROOT,cache:process.env.PSModuleAnalysisCachePath};try{process.env.PROJECT_STORAGE_ROOT=root;require('./project-storage.cjs')();assert.equal(process.env.PROJECT_STORAGE_ROOT,root);assert.equal(path.relative(root,process.env.PSModuleAnalysisCachePath),path.join('.runtime','powershell','ModuleAnalysisCache-bootstrap'));assert.ok(fs.statSync(path.dirname(process.env.PSModuleAnalysisCachePath)).isDirectory());}finally{if(before.root===undefined)delete process.env.PROJECT_STORAGE_ROOT;else process.env.PROJECT_STORAGE_ROOT=before.root;if(before.cache===undefined)delete process.env.PSModuleAnalysisCachePath;else process.env.PSModuleAnalysisCachePath=before.cache;}
});
