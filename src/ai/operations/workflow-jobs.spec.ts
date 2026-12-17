import { DataSource } from 'typeorm';
import { workflowJobs } from './workflow-jobs';
it('pages the complete SQL history with bound filters, actual totals and no private content',async()=>{
 const query=jest.fn().mockResolvedValueOnce([{total:180}]).mockResolvedValueOnce([{id:'fixture',source:'cv',status:'queued',createdAt:new Date()}]),db={query} as unknown as DataSource,id='00000000-0000-4000-8000-000000000001';const result=await workflowJobs(db,{source:'cv',id,status:'queued',page:'4',pageSize:'25'});
 expect(result).toMatchObject({total:180,page:4,pageSize:25,items:[{id:'fixture',source:'cv'}]});
 expect(query.mock.calls[1][0]).toContain('OFFSET @2 ROWS');expect(query.mock.calls[1][1]).toEqual([id,'queued',75,25]);expect(query.mock.calls[1][0]).not.toMatch(/TOP\(25\)|SELECT \*|email|fullName|segmentsJson|sealedPayload/i);
});
it('rejects dynamic source/SQL injection and marks an inaccessible source unavailable',async()=>{
 const query=jest.fn().mockRejectedValue(new Error('private database diagnostic')),db={query} as unknown as DataSource;await expect(workflowJobs(db,{source:'cv;DROP TABLE users'})).rejects.toThrow();expect(query).not.toHaveBeenCalled();const result=await workflowJobs(db,{source:'agent'});expect(result.sources).toEqual([{source:'agent',status:'unavailable',total:null}]);expect(result.total).toBeNull();expect(JSON.stringify(result)).not.toContain('private');
});
it('keeps legacy repository creation timestamps unknown rather than relabeling last update as creation',async()=>{
 const query=jest.fn().mockResolvedValueOnce([{total:1}]).mockResolvedValueOnce([{id:'fixture',source:'repository_creation',status:'legacy_unknown',createdAt:null}]);const result=await workflowJobs({query} as unknown as DataSource,{source:'repository_creation'});
 expect(result.items[0].createdAt).toBeNull();expect(result.total).toBe(1);expect(query.mock.calls[1][0]).toContain('MIN(a.dispatchedAt)');expect(query.mock.calls[1][0]).not.toContain('updatedAt createdAt');
});
it('uses real planning states, safe failure metadata and unknown completion timestamps',async()=>{
 const query=jest.fn().mockResolvedValueOnce([{total:1}]).mockResolvedValueOnce([{id:'plan',source:'generation',status:'failed',createdAt:new Date(),updatedAt:null,errorCode:'AI_PROVIDER_TIMEOUT'}]);
 const result=await workflowJobs({query} as unknown as DataSource,{source:'generation',status:'failed'});
 expect(result.items[0]).toMatchObject({status:'failed',updatedAt:null,errorCode:'AI_PROVIDER_TIMEOUT'});
 const sql=query.mock.calls[1][0];expect(sql).not.toContain("'persisted' status");expect(sql).not.toContain('createdAt updatedAt');
 expect(sql).toContain('ISJSON(errorJson)');expect(sql).toContain('JSON_VALUE');expect(sql).not.toContain('summaryJson');expect(sql).not.toContain('draftJson');
});
