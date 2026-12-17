import { OllamaProvider } from './ollama.provider';
import { pdfImages } from './pdf-images';
const options={endpoint:'http://127.0.0.1:11434',model:'fixture:vision',timeoutMs:1000,contextTokens:4096,maxOutputTokens:128,keepAliveSeconds:30};
const pdf={executable:'E:/project/tools/pdftoppm.exe',storageRoot:'E:/project',maxPages:3,maxBytes:1048576,scalePixels:1280,timeoutMs:1000};
const request={task:'fixture',systemPrompt:'Synthetic rubric only',input:{segments:[]},schemaName:'fixture',validate:(x:unknown)=>x,document:{mimeType:'application/pdf' as const,data:Buffer.from('synthetic-private-pdf'),pageCount:1}};
const response=(data:unknown)=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
it('renders PDF through the bounded adapter and sends images only to a vision-capable local model',async()=>{
 const renderPdf=jest.fn().mockResolvedValue(['synthetic-image']),fetchImpl=jest.fn(async(url:string)=>response(url.endsWith('/api/show')?{capabilities:['completion','vision']}:{model:options.model,done:true,response:'{"ok":true}'}));
 await expect(new OllamaProvider({...options,pdf,renderPdf,fetchImpl}).generateStructured(request)).resolves.toMatchObject({data:{ok:true}});expect(renderPdf).toHaveBeenCalledWith(request.document.data,1,pdf,undefined);expect(fetchImpl).toHaveBeenCalledTimes(2);
});
it('rejects remote-model aliases before transmitting document or prompt',async()=>{
 const renderPdf=jest.fn(),fetchImpl=jest.fn().mockResolvedValue(response({capabilities:['completion','vision'],remote_host:'https://synthetic-upstream.invalid'}));
 await expect(new OllamaProvider({...options,pdf,renderPdf,fetchImpl}).generateStructured(request)).rejects.toThrow('must be local');expect(renderPdf).not.toHaveBeenCalled();expect(fetchImpl).toHaveBeenCalledTimes(1);expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({model:options.model});
});
it('refuses a text-only model instead of inventing PDF layout observations',async()=>{
 const renderPdf=jest.fn(),fetchImpl=jest.fn().mockResolvedValue(response({capabilities:['completion']}));await expect(new OllamaProvider({...options,pdf,renderPdf,fetchImpl}).generateStructured(request)).rejects.toThrow('does not support document images');expect(renderPdf).not.toHaveBeenCalled();
});
it('requires absolute operator paths and bounded verified pages before invoking a PDF tool',async()=>{
 await expect(pdfImages(Buffer.from('fixture'),1,{...pdf,executable:'untrusted-relative.exe'})).rejects.toThrow();await expect(pdfImages(Buffer.from('fixture'),100,pdf)).rejects.toThrow();
});
