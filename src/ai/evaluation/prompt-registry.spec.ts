import { AI_PROMPT_REGISTRY,promptLineage } from './prompt-registry';
import { AI_MENTOR_PROMPT_VERSION } from '../mentor/ai-mentor-prompt';
import { RECRUITMENT_EVALUATION_PROMPT_VERSION } from '../../recruitment/recruitment-prompt';
describe('domain prompt ownership registry',()=>{
 it('keeps23 unique inventory entries with current critical domain versions',()=>{expect(AI_PROMPT_REGISTRY).toHaveLength(23);expect(new Set(AI_PROMPT_REGISTRY.map(x=>x.id)).size).toBe(23);expect(AI_PROMPT_REGISTRY.find(x=>x.id==='mentor')?.version).toBe(AI_MENTOR_PROMPT_VERSION);expect(AI_PROMPT_REGISTRY.find(x=>x.id==='recruitment-evaluation')?.version).toBe(RECRUITMENT_EVALUATION_PROMPT_VERSION);});
 it('records actual domain lineage without publishing prompt content',()=>{expect(promptLineage('code_review','code-review-v4')).toEqual({domainPromptVersion:'code-review-v4',promptIds:['code-review']});expect(JSON.stringify(AI_PROMPT_REGISTRY)).not.toContain('systemPrompt');});
});
