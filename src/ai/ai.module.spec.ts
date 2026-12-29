import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { resolveProvider } from './ai.module';
import { sealToken } from '../github/github-security';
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
 it('activates the saved OpenAI connector at startup with a sealed credential and no network call', async () => {
  const secret = Buffer.alloc(32, 1).toString('base64');
  const stored = { provider: 'openai', model: 'gpt-test', version: 2, credentials: {
    openai: sealToken('synthetic-key', secret, 'vintern:ai-source:openai:'),
  } };
  const config = new ConfigService({ AI_PROVIDER: 'shopaikey', AI_SOURCE_ENCRYPTION_KEY: secret });
  const db = { isInitialized: true, query: jest.fn().mockResolvedValue([{ value: JSON.stringify(stored) }]) } as unknown as DataSource;
  const fetcher = jest.spyOn(global, 'fetch');
  try {
    await expect(resolveProvider(config, db)).resolves.toMatchObject({ name: 'openai', model: 'gpt-test' });
    expect(config.get('AI_SOURCE_ACTIVE_VERSION')).toBe(2);
    expect(fetcher).not.toHaveBeenCalled();
  } finally { fetcher.mockRestore(); }
 });
 it('does not activate a stored cloud connector on a local-only server', async () => {
  const config = new ConfigService({ AI_PROVIDER: 'ollama', AI_LOCAL_ONLY: 'true' });
  const db = { isInitialized: true, query: jest.fn().mockResolvedValue([{ value: '{"provider":"openai","model":"gpt-test","version":2}' }]) } as unknown as DataSource;
  await expect(resolveProvider(config, db)).resolves.toBeNull();
  expect(config.get('AI_SOURCE_CONFIGURATION_ERROR')).toBe(true);
 });
 it('uses the saved ShopAIKey credential and retains the deployment model routes', async () => {
  const secret = Buffer.alloc(32, 2).toString('base64');
  const stored = { provider: 'shopaikey', version: 3, credentials: {
    shopaikey: sealToken('synthetic-replacement', secret, 'vintern:ai-source:shopaikey:'),
  } };
  const config = new ConfigService({ AI_PROVIDER: 'shopaikey', AI_SOURCE_ENCRYPTION_KEY: secret,
    SHOPAIKEY_API_KEY: 'synthetic-original', SHOPAIKEY_ANALYSIS_MODEL: 'gpt-5.4-mini', SHOPAIKEY_BUDGET_MICROCREDITS: '1000000' });
  const db = { isInitialized: true, query: jest.fn().mockResolvedValue([{ value: JSON.stringify(stored) }]) } as unknown as DataSource;
  await expect(resolveProvider(config, db)).resolves.toMatchObject({ name: 'shopaikey' });
  expect(config.get('SHOPAIKEY_API_KEY')).toBe('synthetic-replacement');
  expect(config.get('SHOPAIKEY_ANALYSIS_MODEL')).toBe('gpt-5.4-mini');
 });
});
