import {reviewCommand,reviewCommandHash,reviewDetailPage} from './code-review-operations.policy';
const base={requestId:'12345678-1234-1234-1234-123456789ABC',version:3,reason:'Review interrupted; inspect evidence.',action:'retry',acknowledgeNewExecution:true};
it('requires an explicit new protected execution acknowledgement and canonical command identity',()=>{
 const c=reviewCommand(base);expect(c.requestId).toBe(base.requestId.toLowerCase());
 expect(()=>reviewCommand({...base,acknowledgeNewExecution:false})).toThrow();expect(()=>reviewCommand({...base,version:null})).toThrow();
 expect(reviewCommandHash('ACTOR','JOB',c)).toBe(reviewCommandHash('actor','job',c));expect(reviewCommandHash('other','job',c)).not.toBe(reviewCommandHash('actor','job',c));
});
it.each([{...base,action:'replay'},{...base,version:2147483647},{...base,version:undefined},{...base,extra:true},{...base,requestId:'invalid'},{...base,reason:'short'}])('rejects malformed or unbounded command %#',raw=>expect(()=>reviewCommand(raw)).toThrow());
it('allows cancellation with a known or legacy unknown version, without a retry acknowledgement',()=>{
 expect(reviewCommand({requestId:base.requestId,version:null,action:'cancel',reason:base.reason})).toMatchObject({version:null,action:'cancel'});
 expect(()=>reviewCommand({...base,action:'cancel'})).toThrow();
});
it('accepts only bounded real SQL stream pagination',()=>{
 expect(reviewDetailPage({stream:'attempts',page:'3',pageSize:'25'})).toEqual({stream:'attempts',page:3,pageSize:25});
 for(const raw of [{stream:'payload'},{page:'0'},{pageSize:'1000'},{page:1},{leaseId:'private'}])expect(()=>reviewDetailPage(raw)).toThrow();
});
