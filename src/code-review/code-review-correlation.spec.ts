import { linkCodeReviewAiRun } from './code-review-correlation';

const identity={reviewId:'review',leaseId:'private-lease',submissionId:'submission',internId:'student',actorId:'mentor',taskId:'task',taskVersion:3,headSha:'a'.repeat(40)};
it('links a persisted run before dispatch using scoped immutable business identities and a current review lease',async()=>{
 const query=jest.fn().mockResolvedValue([{changed:1}]);
 await linkCodeReviewAiRun({query},identity,'ai-run');
 expect(query).toHaveBeenCalledTimes(1);
 const [sql,args]=query.mock.calls[0];
 expect(args).toEqual(['review','private-lease','ai-run','submission','student','mentor','task',3,'a'.repeat(40)]);
 expect(sql).toContain("r.status='running'");expect(sql).toContain("a.status='running'");
 expect(sql).toContain("a.resourceType='task_submission'");expect(sql).toContain("a.resourceType='agent_run'");
 expect(sql).toContain("JSON_VALUE(ar.inputJson,'$.businessJobId')");expect(sql).toContain("ar.agentId='code-reviewer'");
 expect(sql).toContain("s.status='submitted'");expect(sql).toContain('t.version=@7');
});
it('refuses a lost lease, stale task/submission or unrelated AI provenance before provider dispatch',async()=>{
 for(const rows of [[],[{changed:0}]])await expect(linkCodeReviewAiRun({query:jest.fn().mockResolvedValue(rows)},identity,'foreign-run')).rejects.toMatchObject({status:409});
});
