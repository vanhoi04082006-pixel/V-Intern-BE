import { createHash } from 'node:crypto';
import { DataSource } from 'typeorm';
import { KnowledgeRetrievalService } from './knowledge-retrieval.service';
import { PermissionsService } from '../rbac/permissions.service';
import { RETRIEVAL_POLICY_VERSION, retrievalPolicy } from './knowledge-retrieval.policy';

const snapshot={schemaVersion:1,code:'git-guide',version:2,status:'published',kind:'guide',audience:'student_safe',purposes:['mentoring'],roleCodes:['frontend'],title:'Synthetic Git',summary:'Git',body:{markdown:'Synthetic guide'},sources:[],tags:[],language:'vi',difficulty:'easy'};
const snapshotJson=JSON.stringify(snapshot),sha256=createHash('sha256').update(snapshotJson).digest('hex');
const row={id:'fake-id',code:snapshot.code,version:2,sha256,snapshotJson};
const scope={policy:retrievalPolicy('knowledge-assistant'),roleCodes:['frontend']};
const bundle={policyVersion:RETRIEVAL_POLICY_VERSION,items:[{code:snapshot.code,version:2,sha256}]};
const setup=(rows:unknown[])=>{const query=jest.fn().mockResolvedValue(rows);return{query,service:new KnowledgeRetrievalService({query}as unknown as DataSource,{}as PermissionsService)};};
describe('revalidate persisted knowledge before replaying model context',()=>{
 it('accepts current permitted references and does not query for empty context',async()=>{
  const {query,service}=setup([row]);
  await expect(service.revalidateAuthorizedScope(scope,[bundle])).resolves.toBeUndefined();
  expect(query.mock.calls[0][1][0]).toBe(JSON.stringify(bundle.items));
  query.mockClear();await service.revalidateAuthorizedScope(scope,[{...bundle,items:[]}]);expect(query).not.toHaveBeenCalled();
 });
 it.each(['missing-or-unpublished','revision-changed','hash-changed','audience-revoked','role-revoked','snapshot-corrupt'])('rejects a %s reference rather than reusing stale text',async reason=>{
  let rows:unknown[]=[row];
  if(reason==='missing-or-unpublished')rows=[];
  if(reason==='revision-changed')rows=[{...row,version:3}];
  if(reason==='hash-changed')rows=[{...row,sha256:'a'.repeat(64)}];
  if(reason==='snapshot-corrupt')rows=[{...row,snapshotJson:snapshotJson+' '}];
  if(reason==='audience-revoked'||reason==='role-revoked'){
   const changed=JSON.stringify({...snapshot,...(reason==='audience-revoked'?{audience:'grading_only'}:{roleCodes:['backend']})});
   // Matching source hash cannot grant an audience/role that current policy denies.
   const changedHash=createHash('sha256').update(changed).digest('hex');
   rows=[{...row,snapshotJson:changed,sha256:changedHash}];
   const {service}=setup(rows);await expect(service.revalidateAuthorizedScope(scope,[{...bundle,items:[{...bundle.items[0],sha256:changedHash}]}])).rejects.toThrow();return;
  }
  const {service}=setup(rows);await expect(service.revalidateAuthorizedScope(scope,[bundle])).rejects.toThrow();
 });
 it('rejects an old policy, malformed manifest and conflicting duplicate identities',async()=>{
  const {service}=setup([row]);
  await expect(service.revalidateAuthorizedScope(scope,[{...bundle,policyVersion:'obsolete'}])).rejects.toThrow();
  await expect(service.revalidateAuthorizedScope(scope,[{...bundle,items:[{...bundle.items[0],version:NaN}]}])).rejects.toThrow();
  await expect(service.revalidateAuthorizedScope(scope,[bundle,{...bundle,items:[{...bundle.items[0],sha256:'b'.repeat(64)}]}])).rejects.toThrow();
 });
});
