import {mkdtemp,mkdir,readdir,symlink} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {pdfImages} from './pdf-images';
const workspace=resolve(__dirname,'../../../..');
const limits={executable:process.execPath,maxPages:3,maxBytes:1048576,scalePixels:256,timeoutMs:1000};
it('rejects a storage root outside the explicit project boundary before creating render files',async()=>{
 const owned=await mkdtemp(join(workspace,'.runtime','pdf-boundary-test-')),prior=process.env.PROJECT_STORAGE_ROOT;
 process.env.PROJECT_STORAGE_ROOT=owned;
 try{await expect(pdfImages(Buffer.from('Synthetic invalid PDF'),1,{...limits,storageRoot:workspace})).rejects.toThrow('storage');}
 finally{if(prior===undefined)delete process.env.PROJECT_STORAGE_ROOT;else process.env.PROJECT_STORAGE_ROOT=prior;}
 expect(await readdir(owned)).toEqual([]);
});
it('refuses a render-root junction and never traverses it, including a dangling target',async()=>{
 const owned=await mkdtemp(join(workspace,'.runtime','pdf-junction-test-')),target=await mkdtemp(join(workspace,'.runtime','pdf-junction-target-'));
 await mkdir(join(owned,'.runtime'));await symlink(target,join(owned,'.runtime','ai-pdf'),'junction');
 await expect(pdfImages(Buffer.from('Synthetic invalid PDF'),1,{...limits,storageRoot:owned})).rejects.toThrow('storage');expect(await readdir(target)).toEqual([]);
 const dangling=await mkdtemp(join(workspace,'.runtime','pdf-dangling-test-'));await mkdir(join(dangling,'.runtime'));await symlink(join(dangling,'missing'),join(dangling,'.runtime','ai-pdf'),'junction');
 await expect(pdfImages(Buffer.from('Synthetic invalid PDF'),1,{...limits,storageRoot:dangling})).rejects.toThrow('storage');expect(await readdir(dangling)).toEqual(['.runtime']);
});
