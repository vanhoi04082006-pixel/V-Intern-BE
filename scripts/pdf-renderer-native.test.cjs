/* Actual renderer + protocol fixture only. Never installs a tool/model or performs model inference. */
require('./project-storage.cjs')();
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{createServer}=require('node:http');
const {pdfImages}=require('../dist/ai/providers/pdf-images'),{OllamaProvider}=require('../dist/ai/providers/ollama.provider');
const root=path.resolve(__dirname,'../..'),renderer=process.env.VINTERN_PDF_FIXTURE_RENDERER;
assert.ok(renderer&&path.isAbsolute(renderer)&&fs.statSync(renderer).isFile(),'Set VINTERN_PDF_FIXTURE_RENDERER to an existing operator-installed renderer; missing tool is not a PASS');
const options={executable:renderer,storageRoot:root,maxPages:3,maxBytes:2097152,scalePixels:600,timeoutMs:5000};
const corpus=path.resolve(__dirname,'../docs/ai-quality/corpus-v3/cv'),renderDir=path.join(root,'.runtime','ai-pdf');
const directories=()=>fs.existsSync(renderDir)?fs.readdirSync(renderDir).sort():[];
function png(encoded){const bytes=Buffer.from(encoded,'base64');assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');assert.equal(bytes.toString('ascii',12,16),'IHDR');assert.ok(bytes.readUInt32BE(16)<=600&&bytes.readUInt32BE(20)<=600);}
test('renders one-page and three-page corpus PDFs through the actual bounded adapter, preserving owned-temp cleanup',{timeout:15000},async()=>{
 const before=directories();for(const [name,pages] of [['cv-backend-excellent-vi',1],['cv-qa-multipage-difficult',3]]){const images=await pdfImages(fs.readFileSync(path.join(corpus,name+'.pdf')),pages,options);assert.equal(images.length,pages);images.forEach(png);}assert.deepEqual(directories(),before);
});
test('rejects malformed PDF and excessive or inconsistent page counts without leaking known temporary files',{timeout:10000},async()=>{
 const before=directories();await assert.rejects(pdfImages(Buffer.from('%PDF-1.4\nSynthetic invalid document\n%%EOF'),1,options),/could not be prepared safely/);await assert.rejects(pdfImages(Buffer.from('synthetic'),4,options),/bounded verified page count/);await assert.rejects(pdfImages(fs.readFileSync(path.join(corpus,'cv-backend-excellent-vi.pdf')),2,options),/could not be prepared safely/);assert.deepEqual(directories(),before);
});
test('honors cancellation before spawning a renderer',async()=>{
 const before=directories(),controller=new AbortController();controller.abort();await assert.rejects(pdfImages(Buffer.from('synthetic'),1,options,controller.signal));assert.deepEqual(directories(),before);
});
test('uses actual PNG output with a loopback Ollama protocol fixture and no runtime inference',{timeout:15000},async()=>{
 const received=[];const server=createServer((req,res)=>{
  const parts=[];let size=0;req.on('data',part=>{size+=part.length;if(size>3145728){req.destroy();return;}parts.push(part);});req.on('end',()=>{
   try{const body=JSON.parse(Buffer.concat(parts).toString('utf8'));received.push({path:req.url,body});res.setHeader('content-type','application/json');
    if(req.url==='/api/show')res.end(JSON.stringify({capabilities:['completion','vision']}));
    else if(req.url==='/api/generate'){assert.equal(body.stream,false);assert.equal(body.images.length,1);body.images.forEach(png);res.end(JSON.stringify({model:'fixture:vision',done:true,response:'{"ok":true}'}));}
    else {res.statusCode=404;res.end('{}');}
   }catch{res.statusCode=400;res.end('{}');}
  });
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{const provider=new OllamaProvider({endpoint:'http://127.0.0.1:'+server.address().port,model:'fixture:vision',contextTokens:8192,maxOutputTokens:128,timeoutMs:5000,keepAliveSeconds:0,pdf:options});
  const result=await provider.generateStructured({task:'synthetic-native-renderer',schemaName:'RendererFixture',systemPrompt:'Synthetic protocol fixture only',input:{synthetic:true},document:{mimeType:'application/pdf',data:fs.readFileSync(path.join(corpus,'cv-backend-excellent-vi.pdf')),pageCount:1},validate:raw=>{assert.deepEqual(raw,{ok:true});return raw;}});
  assert.deepEqual(result.data,{ok:true});assert.deepEqual(received.map(r=>r.path),['/api/show','/api/generate']);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
