import { DataSource } from 'typeorm';
import { localInferenceJobs } from './local-ai-jobs';

it.each([{id:'not-a-uuid'},{offset:'-1'},{offset:'10001'},{offset:['0']},{status:'unknown'},{model:'x\'; DROP TABLE ai_runs'},{agentId:'x'.repeat(129)},{unsupported:'yes'}])('rejects malformed filters before SQL: %j',async filters=>{
 const query=jest.fn();
 await expect(localInferenceJobs({query} as unknown as DataSource,filters)).rejects.toThrow();
 expect(query).not.toHaveBeenCalled();
});
it('parameterizes resource/model/agent filters and bounds pagination without exposing private payload',async()=>{
 const rows=Array.from({length:31},(_,index)=>({id:String(index),status:'QUEUED'}));
 const query=jest.fn().mockResolvedValue(rows),id='00000000-0000-4000-8000-000000000001';
 const result=await localInferenceJobs({query} as unknown as DataSource,{id,model:'fixture:local',agentId:'cv-analyst',status:'QUEUED',offset:'30'});
 expect(result).toMatchObject({limit:30,offset:30,nextOffset:60});expect(result.items).toHaveLength(30);
 expect(query.mock.calls[0][1]).toEqual([id,'QUEUED','fixture:local','cv-analyst',null,30]);
 expect(query.mock.calls[0][0]).not.toContain(id);expect(query.mock.calls[0][0]).toContain('FETCH NEXT 31 ROWS');
 expect(query.mock.calls[0][0]).not.toMatch(/inputJson|outputJson|prompt/);
});
it('does not offer a next page beyond the bounded operational window',async()=>{
 const query=jest.fn().mockResolvedValue(Array.from({length:31},(_,index)=>({id:String(index)})));
 expect(await localInferenceJobs({query} as unknown as DataSource,{offset:'9990'})).toMatchObject({nextOffset:null});
});
