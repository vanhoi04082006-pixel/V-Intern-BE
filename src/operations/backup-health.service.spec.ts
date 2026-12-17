import { ConfigService } from '@nestjs/config';
import { createHash,randomUUID } from 'node:crypto';
import { mkdtempSync,mkdirSync,writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { DataSource } from 'typeorm';
import { PermissionsService } from '../rbac/permissions.service';
import { BackupHealthService } from './backup-health.service';
import { readBackupSources } from './backup-health-inspector';

describe('persistent backup observation lifecycle',()=>{
  const root=resolve(__dirname,'../../..');
  function fixture(){
    const base=mkdtempSync(join(root,'.runtime/backup-health-unit-')),bundle=join(base,'bundle');mkdirSync(bundle);
    const file=join(base,'monitor.json'),sourceId=randomUUID(),bytes=JSON.stringify({schemaVersion:1,sources:[{id:sourceId,label:'Synthetic SQL + CV',artifact:{bundle,expectedManifestHash:'a'.repeat(64)}}]});
    writeFileSync(file,bytes);const config=new ConfigService({NODE_ENV:'test',PROJECT_STORAGE_ROOT:root,BACKUP_MONITOR_CONFIG_FILE:file,BACKUP_MONITOR_CONFIG_SHA256:createHash('sha256').update(bytes).digest('hex')});
    const query=jest.fn().mockResolvedValue([]),transaction=jest.fn(async(fn:unknown,other?:unknown)=>{const body=typeof fn==='function'?fn:other;return (body as (em:unknown)=>Promise<unknown>)({query});});
    const permissions={hasRole:jest.fn().mockResolvedValue(true)},inspector=jest.fn().mockResolvedValue({health:'healthy',bundleIntegrity:'VERIFIED',bundleCreatedAt:new Date().toISOString(),ageMs:1,maxAgeMs:86400000,verifiedBytes:100,sqlArtifactIncluded:true,alerts:[]});
    return {base,file,sourceId,query,transaction,permissions,inspector,config,service:new BackupHealthService({query,transaction}as unknown as DataSource,config,permissions as unknown as PermissionsService,inspector)};
  }
  it('pins private configuration and refuses changed labels or source paths before any inspector',async()=>{
    const f=fixture();await expect(readBackupSources(root,f.file,f.config.get('BACKUP_MONITOR_CONFIG_SHA256')!)).resolves.toMatchObject({sources:[{id:f.sourceId}]});
    writeFileSync(f.file,'{"secret":"PRIVATE_CANARY"}');await expect(f.service.scan()).rejects.toThrow();
    expect(f.inspector).not.toHaveBeenCalled();expect(f.query).not.toHaveBeenCalled();expect(JSON.stringify(f.service.status())).not.toContain('PRIVATE_CANARY');
  });
  it('persists one sanitized real-inspector observation and deduplicates the same time window',async()=>{
    const f=fixture();await f.service.scan();const insert=f.query.mock.calls.find(row=>String(row[0]).startsWith('INSERT INTO backup_health'));
    expect(insert).toBeDefined();expect(insert![1]).toContain('healthy');expect(JSON.stringify(insert)).not.toContain(f.file);
    f.query.mockImplementation(async(sql:unknown)=>String(sql).startsWith('SELECT id FROM backup_health_observations')?[{id:randomUUID()}]:[]);
    await f.service.scan();expect(f.query.mock.calls.filter(row=>String(row[0]).startsWith('INSERT INTO backup_health'))).toHaveLength(1);
  });
  it('serializes overlapping scans and persists unavailable inspector as Unknown instead of healthy',async()=>{
    const f=fixture();let release!:()=>void;f.inspector.mockImplementation(()=>new Promise((_,reject)=>{release=()=>reject(Error('PRIVATE_ERROR_PATH'));}));
    const first=f.service.scan(),second=f.service.scan();expect(first).toBe(second);
    while(!release)await new Promise(resolve=>setImmediate(resolve));release();await first;
    const insert=f.query.mock.calls.find(row=>String(row[0]).startsWith('INSERT INTO backup_health'))!;
    expect(insert[1]).toContain('unknown');expect(JSON.stringify(insert)).toContain('BACKUP_INSPECTOR_UNAVAILABLE');expect(JSON.stringify(insert)).not.toContain('PRIVATE_ERROR_PATH');
  });
  it('checks current Admin role and rejects malformed filters before querying business history',async()=>{
    const f=fixture();f.permissions.hasRole.mockResolvedValue(false);
    await expect(f.service.history(randomUUID(),{})).rejects.toThrow();expect(f.transaction).not.toHaveBeenCalled();
    f.permissions.hasRole.mockResolvedValue(true);await expect(f.service.history(randomUUID(),{page:'0'})).rejects.toThrow();expect(f.transaction).not.toHaveBeenCalled();
  });
  it('does not start automatic collection during tests or after graceful shutdown',async()=>{
    const f=fixture();f.service.onApplicationBootstrap();expect(f.inspector).not.toHaveBeenCalled();await f.service.onModuleDestroy();await f.service.scan();expect(f.inspector).not.toHaveBeenCalled();
  });
  it('does not persist a child result delivered after cancellation during graceful shutdown',async()=>{
    const f=fixture();let release!:(value:unknown)=>void;f.inspector.mockImplementation(()=>new Promise(resolve=>{release=resolve;}));
    const running=f.service.scan();while(!release)await new Promise(resolve=>setImmediate(resolve));
    const stopped=f.service.onModuleDestroy();release({health:'healthy',bundleIntegrity:'VERIFIED',bundleCreatedAt:new Date().toISOString(),ageMs:1,maxAgeMs:86400000,verifiedBytes:100,sqlArtifactIncluded:true,alerts:[]});
    await stopped;await running;expect(f.query).not.toHaveBeenCalled();
  });
  it('keeps totals and page rows under a serializable SQL snapshot to reject insertion phantoms',async()=>{
    const f=fixture(),actor=randomUUID();
    f.query.mockImplementation(async(sql:unknown)=>{
      const text=String(sql);if(text.includes('DECLARE @active'))return [{id:actor,status:'active'}];
      if(text.includes('COUNT_BIG(*) total'))return [{total:0}];
      if(text==='SELECT SYSUTCDATETIME() observedAt')return [{observedAt:new Date()}];return [];
    });
    await expect(f.service.history(actor,{})).resolves.toMatchObject({total:0,items:[]});
    await expect(f.service.latest(actor,{})).resolves.toMatchObject({total:0,items:[]});
    expect(f.transaction.mock.calls.every(row=>row[0]==='SERIALIZABLE')).toBe(true);
  });
  it('normalizes SQL bigint strings to safe measured API numbers without fabricating unknown values',async()=>{
    const f=fixture(),actor=randomUUID();
    f.query.mockImplementation(async(sql:unknown)=>{
      const text=String(sql);if(text.includes('DECLARE @active'))return [{id:actor,status:'active'}];
      if(text.includes('COUNT_BIG(*) total'))return [{total:'1'}];
      if(text==='SELECT SYSUTCDATETIME() observedAt')return [{observedAt:new Date()}];
      return [{id:randomUUID(),ageMs:'100',maxAgeMs:'86400000',verifiedBytes:'64',acknowledgementCount:0,alertsJson:'[]'}];
    });
    const result=await f.service.history(actor,{});expect(result.total).toBe(1);expect(result.items[0]).toMatchObject({ageMs:100,maxAgeMs:86400000,verifiedBytes:64});
    f.query.mockImplementation(async(sql:unknown)=>{const text=String(sql);if(text.includes('DECLARE @active'))return [{id:actor,status:'active'}];return [{total:'9007199254740992'}];});
    await expect(f.service.history(actor,{})).rejects.toThrow('NUMERIC_CONTRACT');
  });
});
