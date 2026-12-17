import {cvQualityRequest} from './cv-screening.service';
const criterion={weight:25,instructions:'Synthetic bounded rubric instruction'};
const policy={threshold:60,criteria:{content:criterion,layout:criterion,presentation:criterion,readability:criterion},examples:''};
const item={level:3,reason:'Synthetic visible observation',ref:null,quote:null,page:1};
const output={content:{...item},layout:{...item},presentation:{...item},readability:{...item}};
it('reuses the production visual request and preserves exact textual citation grounding',()=>{
 const request=cvQualityRequest(policy,Buffer.from('synthetic PDF'),1,[{ref:'p1',text:'Implemented TypeScript validation'}]);
 expect(request.task).toBe('cv-quality-screening');expect(request.document?.pageCount).toBe(1);
 expect(request.validate({...output,content:{...item,ref:'p1',quote:'TypeScript validation'}}).content.quote).toBe('TypeScript validation');
 expect(()=>request.validate({...output,content:{...item,ref:'p1',quote:'invented experience'}})).toThrow('EVIDENCE_INVALID');
});
it('rejects a citation to a visual page absent from the supplied CV',()=>{
 const request=cvQualityRequest(policy,Buffer.from('synthetic PDF'),1,[]);
 expect(()=>request.validate({...output,layout:{...item,page:2}})).toThrow('PAGE');
});
