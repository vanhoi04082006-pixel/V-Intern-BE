import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { PermissionsService } from '../../rbac/permissions.service';
import { AiOperationsService } from './ai-operations.service';
describe('secured aggregate AI operations',()=>{
 it('rejects non-admin before SQL and never equates credentials with verified provider capability',async()=>{
  const query=jest.fn().mockResolvedValue([{}]),permissions={hasRole:jest.fn().mockResolvedValue(false)};
  const svc=new AiOperationsService({query}as unknown as DataSource,new ConfigService({AI_PROVIDER:'gemini',AI_API_KEY:'synthetic-test-only'}),permissions as unknown as PermissionsService);
  await expect(svc.overview('synthetic')).rejects.toThrow();expect(query).not.toHaveBeenCalled();permissions.hasRole.mockResolvedValue(true);
  const result=await svc.overview('synthetic');expect(result.provider.credentialsPresent).toBe(true);expect(result.provider.capabilityStatus).toBe('not_runtime_verified');expect(JSON.stringify(result)).not.toContain('synthetic-test-only');
 });
});
