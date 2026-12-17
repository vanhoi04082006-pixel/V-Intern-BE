require('./project-storage.cjs')();
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),PDFDocument=require('pdfkit');
const {makeCv,makeInterviews,makeCode,makeAdvisories}=require('./quality-corpus.cjs');
const {resolveProjectPath}=require('./project-storage.cjs');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const gitHash=(type,bytes)=>crypto.createHash('sha1').update(type+' '+bytes.length+'\0').update(bytes).digest('hex');
function local(root,file){return resolveProjectPath(root,file);}
async function pdfFile(sample,target){
 const font=path.join(path.dirname(require.resolve('dejavu-fonts-ttf/package.json')),'ttf','DejaVuSans.ttf');
 const opaqueId=hash(JSON.stringify(sample.id)).slice(0,16);
 await new Promise((resolve,reject)=>{
  const stream=fs.createWriteStream(target,{flags:'wx'}),doc=new PDFDocument({size:'A4',margin:44,compress:true,info:{Title:opaqueId,Author:'V-INTERN synthetic fixture generator',Subject:'Synthetic CV; no real person or semantic approval',CreationDate:new Date('2026-12-04T00:00:00Z')}});
  stream.on('finish',resolve);stream.on('error',reject);doc.on('error',reject);doc.pipe(stream);doc.font(font).fontSize(9).fillColor('#555555').text('V-INTERN | SYNTHETIC QUALIFICATION CV | '+opaqueId);
  doc.moveDown().fontSize(18).fillColor('#15283B').text(sample.input.syntheticName);doc.fontSize(11).fillColor('#263445').text(sample.roleCode+' | '+sample.input.language.toUpperCase());doc.moveDown();
  const two=sample.input.layout==='two-column',start=doc.y;
  const levels=sample.input.proposedCriteria;
  sample.input.sections.forEach((section,index)=>{
   if(levels.layout.level===1&&index>0){doc.addPage();doc.font(font);}
   const width=two?235:506,x=two&&index%2?310:44;
   if(two)doc.y=start+Math.floor(index/2)*240;
   doc.fontSize(levels.presentation.level===1?(index%2?8:15):levels.presentation.level===2?10:12).fillColor('#15283B').text(section.heading,x,doc.y,{width});doc.moveDown(levels.layout.level===2?0:.3);
   doc.fontSize(levels.readability.level===1?6.5:levels.readability.level===2?8:10.5).fillColor(levels.readability.level<=2?'#777777':'#222222').text(section.text,x,doc.y,{width,lineGap:levels.layout.level===2?0:3});if(levels.layout.level!==2)doc.moveDown();
  });doc.end();
 });
}
async function prepare({root,output,snapshotFile}){
 root=fs.realpathSync(root);output=local(root,output);snapshotFile=local(root,snapshotFile);if(fs.existsSync(output))throw Error('Corpus versions are immutable; choose a fresh output directory');
 const free=fs.statfsSync(root);if(free.bavail*free.bsize<536870912)throw Error('SAFE_STOP_CORPUS_DISK');
 const snapshot=JSON.parse(fs.readFileSync(snapshotFile,'utf8'));if(!snapshot.roles||!snapshot.rubrics||snapshot.roles.length<1)throw Error('Published business snapshot required');
 const cv=makeCv(snapshot),interviews=makeInterviews(),code=makeCode(),advisories=makeAdvisories(),samples=[...cv,...interviews,...code,...advisories];
 const roleCodes=new Set(snapshot.roles.map(r=>r.code));if(samples.some(s=>!roleCodes.has(s.roleCode)))throw Error('Fixture role outside published catalog');
 fs.mkdirSync(output,{recursive:true});fs.mkdirSync(path.join(output,'cv'));fs.mkdirSync(path.join(output,'code'));
 const artifacts=[];
 for(const sample of cv){const relative='cv/'+sample.id+'.pdf',file=path.join(output,relative);await pdfFile(sample,file);sample.input.documentPath=relative;artifacts.push({path:relative,sha256:hash(fs.readFileSync(file)),bytes:fs.statSync(file).size});}
 for(const sample of code){const folder=path.join(output,'code',sample.id);fs.mkdirSync(folder);for(const [name,text]of Object.entries(sample.input.files))fs.writeFileSync(path.join(folder,name),text,{flag:'wx'});fs.writeFileSync(path.join(folder,'COMMIT_OBJECT.txt'),sample.input.commitObject,{flag:'wx'});fs.writeFileSync(path.join(folder,'changes.diff'),Object.entries(sample.input.files).map(([name,text])=>'diff --git a/'+name+' b/'+name+'\nnew file mode 100644\n--- /dev/null\n+++ b/'+name+'\n@@ -0,0 +1,'+(text.trimEnd().split('\n').length)+' @@\n'+text.trimEnd().split('\n').map(line=>'+'+line).join('\n')+'\n').join(''),{flag:'wx'});if(gitHash('commit',Buffer.from(sample.input.commitObject))!==sample.input.commitSha)throw Error('Synthetic commit hash mismatch');sample.input.fixtureDirectory='code/'+sample.id;}
 const manifest={schemaVersion:1,id:'vintern-business-quality',version:path.basename(output),classification:'synthetic',semanticLabels:'PROVISIONAL',humanReviewed:0,independentVerified:0,approved:0,counts:{cv:cv.length,interview:interviews.length,code:code.length,advisory:advisories.length},rubricSnapshotSha256:hash(fs.readFileSync(snapshotFile)),splitPolicy:'Stable ID hash; language-equivalent CV pairs remain in the same split; acceptance labels never tuned after model output',sourceRules:{cv:'src/applications/cv-screening.service.ts',interview:'src/recruitment/scoring.ts',code:'src/submissions/submission-policy.ts and src/code-review/code-review-policy.ts'},artifacts};
 fs.writeFileSync(path.join(output,'samples.json'),JSON.stringify(samples,null,2),{flag:'wx'});manifest.samplesSha256=hash(fs.readFileSync(path.join(output,'samples.json')));fs.copyFileSync(snapshotFile,path.join(output,'published-rubric-snapshot.json'),fs.constants.COPYFILE_EXCL);fs.writeFileSync(path.join(output,'manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});fs.writeFileSync(path.join(output,'manifest.sha256'),hash(fs.readFileSync(path.join(output,'manifest.json'))),{flag:'wx'});
 return {output,counts:manifest.counts,samplesSha256:manifest.samplesSha256,status:'AI_ASSISTED',semanticAcceptance:'NOT VERIFIED'};
}
module.exports={prepare};
if(require.main===module){const root=path.resolve(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..'));prepare({root,output:process.argv[2]??'',snapshotFile:path.join(__dirname,'../docs/ai-quality/published-rubric-snapshot.json')}).then(result=>console.log(JSON.stringify(result))).catch(error=>{console.error(error.message);process.exitCode=1;});}
