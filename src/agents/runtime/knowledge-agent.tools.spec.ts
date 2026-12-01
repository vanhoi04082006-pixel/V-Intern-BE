import { KnowledgeAgentTools } from './knowledge-agent.tools';
import { AgentStateStore } from './agent-state.store';
import { KnowledgeRetrievalService } from '../../knowledge/knowledge-retrieval.service';
import { validateAgentDecision } from '../definitions/knowledge-assistant.definition';
import type { AgentObservation } from '../definitions/knowledge-assistant.definition';
import { stateHash } from './agent-state.store';
it('presents the same canonical citation ID in tool content and its evidence manifest', async () => {
  const state = { executeTool: async (_lease: unknown, _key: unknown, _tool: unknown, _args: unknown, effect: () => Promise<unknown>) => effect() } as unknown as AgentStateStore;
  const retrieval = { resolve: async () => ({}), search: async () => ({ policyVersion: 'v1', items: [{ id: 'uppercase-database-uuid', code: 'git-proof', version: 2,
    sha256: 'a'.repeat(64), title: 'Git', sources: [], content: 'git status', trust: 'reference_data' }] }) } as unknown as KnowledgeRetrievalService;
  const tools = new KnowledgeAgentTools(state, retrieval);
  const result = await tools.invoke({ runId: 'run', actorId: 'actor', owner: 'owner' }, undefined,
    validateAgentDecision({ action: 'tool', toolName: 'knowledge_search', query: 'Git', answer: '', citationIds: [], insufficientEvidence: false }), 'decision-1');
  expect((result.payload.items as Array<{ id: string }>).map(item => item.id)).toEqual(result.evidence.map(item => item.id));
  expect(result.evidence[0].id).toBe('k:git-proof@2');
});

describe('persisted tool context remains authorized',()=>{
  const snapshot={code:'frontend',name:'Synthetic frontend',description:'Synthetic',version:1,requiredSkills:[]};
  const evidence={id:'c:frontend@1',kind:'career' as const,code:'frontend',version:1,sha256:stateHash(JSON.stringify(snapshot)),title:snapshot.name,sources:[]};
  const observation:AgentObservation={tool:'career_role',callKey:'decision-1',evidence:[evidence],payload:{role:snapshot,trust:'reference_data'}};
  const setup=(current:unknown)=>{
    const findOneBy=jest.fn().mockResolvedValue(current),revalidateAuthorizedScope=jest.fn().mockResolvedValue(undefined);
    const retrieval={resolve:jest.fn().mockResolvedValue({policy:{},roleCodes:['frontend']}),revalidateAuthorizedScope};
    return{findOneBy,retrieval,tools:new KnowledgeAgentTools({db:{getRepository:()=>({findOneBy})}}as unknown as AgentStateStore,retrieval as unknown as KnowledgeRetrievalService)};
  };
  it('accepts current career evidence and fails closed after revision/archive or selected career changes',async()=>{
    const row={...snapshot,requiredSkillsJson:'[]'},current=setup(row);await expect(current.tools.revalidate('actor','frontend',[observation])).resolves.toBeUndefined();
    for(const stale of [null,{...row,version:2},{...row,description:'Changed'}])await expect(setup(stale).tools.revalidate('actor','frontend',[observation])).rejects.toThrow();
    await expect(current.tools.revalidate('actor','backend',[observation])).rejects.toThrow();
  });
  it('re-resolves actor grants and checks the persisted knowledge manifest before use',async()=>{
    const {tools,retrieval}=setup(null),knowledge:AgentObservation={tool:'knowledge_search',callKey:'decision-1',evidence:[],payload:{policyVersion:'knowledge-retrieval-v1',items:[]}};
    await tools.revalidate('actor','frontend',[knowledge]);expect(retrieval.resolve).toHaveBeenCalledWith('actor','knowledge-assistant',{roleCode:'frontend'});
    expect(retrieval.revalidateAuthorizedScope).toHaveBeenCalledWith(expect.anything(),[{policyVersion:'knowledge-retrieval-v1',items:[]}]);
    retrieval.resolve.mockRejectedValue(Error('Revoked'));await expect(tools.revalidate('actor','frontend',[knowledge])).rejects.toThrow('Revoked');
  });
});
