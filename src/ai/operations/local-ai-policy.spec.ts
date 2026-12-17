import { ConfigService } from '@nestjs/config';
jest.mock('../transport/ollama-http',()=>({createOllamaHttp:()=> (url:string,init:RequestInit)=>fetch(url,init)}));
import { DataSource } from 'typeorm';
import { checkLocalPolicyModel, readLocalPolicy, saveLocalPolicy, validateLocalPolicy } from './local-ai-policy';

const policy = {version:0, endpoint:'http://127.0.0.1:11434',model:'local-model:small',modelMap:{'cv-analyst':'local-model:small'},timeoutMs:30000,contextTokens:8192,maxOutputTokens:1024,keepAliveSeconds:30,maxRetries:0};
describe('validated local startup policy', () => {
  const config=new ConfigService({});
  it('allows shared models and rejects unknown keys, cloud, credentials, public HTTP and excess output', () => {
    expect(validateLocalPolicy(policy,config)).toEqual(policy);
    for(const bad of [{...policy,model:'model-cloud'},{...policy,endpoint:'http://user:secret@127.0.0.1:11434'},{...policy,endpoint:'http://example.com'},{...policy,modelMap:{unknown:'local'}},{...policy,maxOutputTokens:8192},{...policy,secret:'never-store'}]) expect(()=>validateLocalPolicy(bad,config)).toThrow();
  });
  it('marks corrupt stored policy; it does not call it active or valid', async () => {
    const db={query:jest.fn().mockResolvedValue([{value:'{}'}])} as unknown as DataSource;
    expect(await readLocalPolicy(db,config)).toMatchObject({invalid:true,source:'invalid_database'});
  });
  it('checks local model metadata without generating or pulling, rejects a remote alias',async()=>{
    const fetcher=jest.spyOn(global,'fetch').mockResolvedValue(new Response(JSON.stringify({capabilities:['completion','vision']}),{headers:{'content-type':'application/json'}}));
    try{
      expect(await checkLocalPolicyModel(config,policy)).toMatchObject({model:policy.model,documentImages:true,inferencePerformed:false});
      expect(fetcher).toHaveBeenCalledTimes(1);expect(String(fetcher.mock.calls[0][0])).toMatch(/\/api\/show$/);
      fetcher.mockResolvedValue(new Response(JSON.stringify({capabilities:['completion'],remote_host:'https://cloud.invalid'}),{headers:{'content-type':'application/json'}}));
      await expect(checkLocalPolicyModel(config,policy)).rejects.toThrow('must be local');
    }finally{fetcher.mockRestore();}
  });
  it('serializes the version check, persists no secrets, and audits the deferred apply', async () => {
    const query=jest.fn(async(sql:string):Promise<Array<Record<string,unknown>>>=>sql.includes('FROM users')?[{status:'active'}]:[]);
    const db={transaction:(fn:(em:unknown)=>unknown)=>fn({query})} as unknown as DataSource;
    expect(await saveLocalPolicy(db,config,'synthetic-admin',policy)).toMatchObject({policy:{version:1},appliesAfterRestart:true,activeVersion:0});
    expect(query.mock.calls[1][0]).toContain('UPDLOCK,HOLDLOCK');expect(query.mock.calls[1][0]).toContain('system_settings');
    expect(query.mock.calls[3][0]).toContain('audit_logs');expect(query).toHaveBeenCalledTimes(4);
    query.mockReset().mockImplementation(async(sql:string)=>sql.includes('FROM users')?[{status:'active'}]:[{value:JSON.stringify({...policy,version:3})}]);
    await expect(saveLocalPolicy(db,config,'synthetic-admin',policy)).rejects.toThrow('changed');
    expect(query).toHaveBeenCalledTimes(2); // Actor admission plus version read; stale policy cannot be written.
    expect(query.mock.calls.some(([sql])=>/^UPDATE|^INSERT/.test(sql))).toBe(false);
  });
});
