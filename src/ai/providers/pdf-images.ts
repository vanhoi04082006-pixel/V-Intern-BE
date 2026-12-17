import { execFile } from 'node:child_process';
import { lstat,mkdir,mkdtemp,readFile,readdir,realpath,rmdir,unlink,writeFile } from 'node:fs/promises';
import { isAbsolute,join,relative,resolve,sep } from 'node:path';
import { promisify } from 'node:util';
import { AiProviderError } from '../ai-errors';
const run=promisify(execFile);
export interface PdfImageOptions { executable:string;storageRoot:string;maxPages:number;maxBytes:number;scalePixels:number;timeoutMs:number }
async function renderRoot(storageRoot:string){
 try{
  const configured=resolve(process.env.PROJECT_STORAGE_ROOT??storageRoot),project=await realpath(configured),equal=(a:string,b:string)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
  if(!equal(configured,project))throw Error('Reparse project root');
  const target=resolve(storageRoot,'.runtime','ai-pdf'),child=relative(project,target);
  if(child==='..'||child.startsWith('..'+sep)||isAbsolute(child))throw Error('Outside project');
  let current=project;
  for(const part of child.split(sep).filter(Boolean)){
   current=join(current,part);
   try{await mkdir(current);}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
   const info=await lstat(current);if(!info.isDirectory()||info.isSymbolicLink())throw Error('Reparse render root');
  }
  return target;
 }catch{throw new AiProviderError('request','PDF storage path must remain inside the configured project without reparse directories.');}
}
/** Operator-installed pdftoppm. No installation, model load, shell, network, or arbitrary source path. */
export async function pdfImages(data:Buffer,pages:number|undefined,options:PdfImageOptions,signal?:AbortSignal):Promise<string[]>{
 if(!isAbsolute(options.executable)||!isAbsolute(options.storageRoot)||typeof pages!=='number'||!Number.isSafeInteger(pages)||pages<1||pages>options.maxPages||data.length>5*1024*1024)throw new AiProviderError('request','PDF rendering requires a configured tool and a bounded verified page count.');
 for(const [n,min,max]of [[options.maxPages,1,16],[options.maxBytes,1024,8*1024*1024],[options.scalePixels,256,2048],[options.timeoutMs,1000,60000]])if(!Number.isSafeInteger(n)||n<min||n>max)throw Error('Invalid PDF image resource limits.');
 signal?.throwIfAborted();const root=await renderRoot(options.storageRoot);const directory=await mkdtemp(join(root,'render-')),input=join(directory,'input.pdf');
 try{
  await writeFile(input,data,{flag:'wx',mode:0o600});
  await run(options.executable,['-png','-f','1','-l',String(pages),'-scale-to',String(options.scalePixels),input,join(directory,'page')],{windowsHide:true,timeout:options.timeoutMs,maxBuffer:32768,signal,env:{PATH:process.env.PATH??'',SystemRoot:process.env.SystemRoot??'',WINDIR:process.env.WINDIR??'',TEMP:directory,TMP:directory,TMPDIR:directory,HOME:directory,USERPROFILE:directory,APPDATA:directory,LOCALAPPDATA:directory,XDG_CACHE_HOME:directory}});
  const files=(await readdir(directory)).filter(name=>/^page-\d+\.png$/.test(name)).sort((a,b)=>Number(a.match(/\d+/)?.[0])-Number(b.match(/\d+/)?.[0]));
  if(files.length!==pages||files.some((file,index)=>Number(file.match(/\d+/)?.[0])!==index+1))throw Error('Incomplete render');let total=0;const images:string[]=[];
  for(const file of files){signal?.throwIfAborted();const path=join(directory,file),info=await lstat(path);if(!info.isFile()||info.isSymbolicLink()||(total+=info.size)>options.maxBytes)throw Error('Image limit');const bytes=await readFile(path);if(bytes.length<33||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||bytes.toString('ascii',12,16)!=='IHDR'||[bytes.readUInt32BE(16),bytes.readUInt32BE(20)].some(size=>size<1||size>options.scalePixels))throw Error('Invalid PNG');images.push(bytes.toString('base64'));}
  return images;
 }catch{signal?.throwIfAborted();throw new AiProviderError('request','PDF images could not be prepared safely.');}
 finally{
  // Delete only known regular files in this fresh owned directory, never traverse links recursively.
  for(const file of await readdir(directory).catch(()=>[])){if(file!=='input.pdf'&&!/^page-\d+\.png$/.test(file))continue;const path=join(directory,file),info=await lstat(path).catch(()=>null);if(info?.isFile()&&!info.isSymbolicLink())await unlink(path).catch(()=>undefined);}
  await rmdir(directory).catch(()=>undefined);
 }
}
