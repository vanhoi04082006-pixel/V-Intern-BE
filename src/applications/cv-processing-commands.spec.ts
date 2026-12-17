import { ConflictException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { cvProcessingCommand } from './cv-processing-commands';

const actor='00000000-0000-4000-8000-000000000001',id='00000000-0000-4000-8000-000000000002';
const input={requestId:'00000000-0000-4000-8000-000000000003',version:'0x0000000000000001'};
describe('CV monitor commands',()=>{
 it('rejects stale commands before any domain mutation',async()=>{
  const query=jest.fn().mockResolvedValueOnce([{id:actor,status:'active'}]).mockResolvedValueOnce([]).mockResolvedValueOnce([{version:'0x0000000000000002'}]);
  const db={transaction:(fn:(em:unknown)=>unknown)=>fn({query})} as unknown as DataSource;
  await expect(cvProcessingCommand(db,actor,id,'cancel',input)).rejects.toBeInstanceOf(ConflictException);
  expect(query.mock.calls.some(([sql])=>/^UPDATE|^INSERT/.test(sql))).toBe(false);
 });
 it('replays only the exact previously committed command, without repeating its mutation or audit',async()=>{
  const query=jest.fn();
  const db={transaction:(fn:(em:unknown)=>unknown)=>fn({query})} as unknown as DataSource;
  // Hash verification is deliberately tested by obtaining a real hash from the command contract.
  const {createHash}=await import('node:crypto');
  query.mockImplementation(async(sql:string)=>sql.includes('FROM users')?[{id:actor,status:'active'}]:[{actorId:actor,applicationId:id,action:'cancel',requestHash:createHash('sha256').update(JSON.stringify([actor,id,'cancel',input.version])).digest('hex'),resultJson:JSON.stringify({id,status:'cancelled'})}]);
  expect(await cvProcessingCommand(db,actor,id,'cancel',input)).toEqual({id,status:'cancelled'});
  expect(query).toHaveBeenCalledTimes(2); // Current actor lock, then the exact stored receipt; no new mutation/audit.
  expect(query.mock.calls.some(([sql])=>/^UPDATE|^INSERT/.test(sql))).toBe(false);
  await expect(cvProcessingCommand(db,actor,id,'retry',input)).rejects.toBeInstanceOf(ConflictException);
 });
});
