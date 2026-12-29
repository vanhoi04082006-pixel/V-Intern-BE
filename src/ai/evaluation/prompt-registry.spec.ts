import { AI_PROMPT_REGISTRY,promptLineage } from './prompt-registry';
import { AI_MENTOR_PROMPT_VERSION } from '../mentor/ai-mentor-prompt';
import { RECRUITMENT_EVALUATION_PROMPT_VERSION } from '../../recruitment/recruitment-prompt';
import { CODE_REVIEW_PROMPT_VERSION } from '../../code-review/code-review.service';
describe('domain prompt ownership registry',()=>{
 it('tracks the current task-scoped code review prompt version',()=>{expect(AI_PROMPT_REGISTRY.find(x=>x.id==='code-review')?.version).toBe(CODE_REVIEW_PROMPT_VERSION);});
 it('keeps 24 unique inventory entries with current domain versions',()=>{
  expect(AI_PROMPT_REGISTRY).toHaveLength(24);
  expect(new Set(AI_PROMPT_REGISTRY.map(x=>x.id)).size).toBe(24);
  expect(AI_PROMPT_REGISTRY.find(x=>x.id==='mentor')?.version).toBe(AI_MENTOR_PROMPT_VERSION);
  expect(AI_PROMPT_REGISTRY.find(x=>x.id==='recruitment-evaluation')?.version).toBe(RECRUITMENT_EVALUATION_PROMPT_VERSION);
  expect(AI_PROMPT_REGISTRY.find(x=>x.id==='report-suggestions')?.version).toBe('report-suggestion-v1');
 });
 it('records actual domain lineage without publishing prompt content',()=>{expect(promptLineage('code_review','code-review-v4')).toEqual({domainPromptVersion:'code-review-v4',promptIds:['code-review']});expect(JSON.stringify(AI_PROMPT_REGISTRY)).not.toContain('systemPrompt');});
});
