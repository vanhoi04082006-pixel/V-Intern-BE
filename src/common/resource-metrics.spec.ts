import { projectDiskSnapshot, sqlPoolSnapshot } from './resource-metrics';
import { resolve } from 'node:path';

it('reads actual pool counters without exposing connection configuration', () => {
  expect(sqlPoolSnapshot({isInitialized:true,options:{type:'mssql',password:'private'},driver:{master:{connected:true,size:4,available:1,borrowed:2,pending:3}}})).toEqual({status:'available',source:'mssql-primary-pool',size:4,idle:1,borrowed:2,pendingAcquires:3});
});
it('reports unknown for absent or inconsistent pool counters', () => {
  expect(sqlPoolSnapshot({}).size).toBeNull();
  expect(sqlPoolSnapshot({isInitialized:true,options:{type:'mssql'},driver:{master:{connected:true,size:1,available:1,borrowed:1,pending:0}}}).status).toBe('unavailable');
});
it('checks filesystem units and rejects impossible or unsafe byte totals', () => {
  expect(projectDiskSnapshot(resolve('..'),()=>({bsize:4096n,blocks:100n,bfree:30n,bavail:20n}))).toEqual({status:'available',source:'project-filesystem',totalBytes:409600,freeBytes:122880,availableBytes:81920});
  expect(projectDiskSnapshot(resolve('..'),()=>({bsize:4096n,blocks:BigInt(Number.MAX_SAFE_INTEGER),bfree:1n,bavail:1n})).availableBytes).toBeNull();
});
