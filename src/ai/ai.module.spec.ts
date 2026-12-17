import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { resolveProvider } from './ai.module';
describe('environment-independent provider selection',()=>{
 it('boots with Ollama unconfigured and never contacts the runtime during provider resolution',async()=>{
  const fetcher=jest.spyOn(global,'fetch'),query=jest.fn().mockResolvedValue([]);
  try{expect(await resolveProvider(new ConfigService({AI_PROVIDER:'ollama',OLLAMA_MODEL:''}),{query} as unknown as DataSource)).toBeNull();expect(fetcher).not.toHaveBeenCalled();}finally{fetcher.mockRestore();}
 });
 it('fails closed for a corrupt stored policy without substituting mock',async()=>{
  const config=new ConfigService({AI_PROVIDER:'ollama'});
  expect(await resolveProvider(config,{query:jest.fn().mockResolvedValue([{value:'{}'}])} as unknown as DataSource)).toBeNull();expect(config.get('LOCAL_AI_CONFIG_ERROR')).toBe(true);
 });
 it('keeps non-AI startup possible when environment endpoint or resource settings are invalid',async()=>{
  const config=new ConfigService({AI_PROVIDER:'ollama',OLLAMA_MODEL:'local',OLLAMA_BASE_URL:'http://public.invalid:11434'});
  expect(await resolveProvider(config,{query:jest.fn().mockResolvedValue([])} as unknown as DataSource)).toBeNull();expect(config.get('LOCAL_AI_CONFIG_ERROR')).toBe(true);
 });
 it('forbids production mock, mock against primary data, and cloud under local-only policy',async()=>{
  for(const values of [{AI_PROVIDER:'mock',NODE_ENV:'production',AI_MOCK_ENABLED:'true',DB_NAME:'VIntern_LocalAI_fixture'},{AI_PROVIDER:'mock',NODE_ENV:'development',AI_MOCK_ENABLED:'true',DB_NAME:'VIntern_M2_BROWSER'},{AI_PROVIDER:'shopaikey',AI_LOCAL_ONLY:'true'}])await expect(resolveProvider(new ConfigService(values),{} as DataSource)).rejects.toThrow();
 });
});
