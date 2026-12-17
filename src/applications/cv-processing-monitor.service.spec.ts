import { DataSource } from 'typeorm';
import { PermissionsService } from '../rbac/permissions.service';
import { CvProcessingMonitor } from './cv-processing-monitor.service';
describe('CV monitor authorization and privacy',()=>{
 it('rejects non-admin before any candidate SQL is read',async()=>{
  const query=jest.fn(),permissions={hasRole:jest.fn().mockResolvedValue(false)};
  const service=new CvProcessingMonitor({query} as unknown as DataSource,permissions as unknown as PermissionsService);
  await expect(service.list('ordinary',{search:'private'})).rejects.toThrow();
  await expect(service.detail('ordinary','00000000-0000-4000-8000-000000000001','1')).rejects.toThrow();
  expect(query).not.toHaveBeenCalled();
 });
 it('does not interpolate candidate search or select private CV payloads and returns whole-system totals',async()=>{
  const query=jest.fn().mockResolvedValueOnce([{id:'fixture'}]).mockResolvedValueOnce([{total:80}]).mockResolvedValueOnce([{total:300,waitingForAi:25}]);
  const service=new CvProcessingMonitor({query} as unknown as DataSource,{hasRole:jest.fn().mockResolvedValue(true)} as unknown as PermissionsService);
  expect(await service.list('admin',{page:'3',search:'A_%'})).toMatchObject({total:80,page:3,pageSize:25,summary:{total:300,waitingForAi:25}});
  expect(query.mock.calls[0][0]).toContain('OFFSET @5 ROWS');expect(query.mock.calls[0][1][5]).toBe(50);
  expect(query.mock.calls[0][0]).not.toContain('A_%');expect(query.mock.calls.map(([sql])=>sql).join('\n')).not.toMatch(/SELECT \*|segmentsJson|factsJson|matchJson|verificationHash|capabilityHash/);
 });
});
