import { boundedHistory, estimatedInputUnits } from './context-budget';
describe('bounded, user-isolated conversational context',()=>{
 it('keeps only preceding turns inside a conservative byte budget and never splits Unicode',()=>{
  const rows=[{role:'user' as const,content:'old'.repeat(100),sequence:1},{role:'assistant' as const,content:'Giải thích tiếng Việt 😀'.repeat(100),sequence:2},{role:'user' as const,content:'future',sequence:4}];
  const result=boundedHistory(rows,3,400);expect(result.messages.some(x=>x.content==='future')).toBe(false);expect(result.estimatedUnits).toBeLessThanOrEqual(400);expect(result.messages.every(x=>!x.content.includes('\uFFFD'))).toBe(true);expect(result.truncated).toBe(true);
 });
 it('counts serialization/UTF8 overhead honestly instead of claiming a tokenizer guarantee',()=>{expect(estimatedInputUnits({text:'Việt'})).toBeGreaterThan(4);});
});
