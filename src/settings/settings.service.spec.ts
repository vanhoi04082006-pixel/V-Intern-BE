import { SettingsService } from './settings.service';
import { Repository } from 'typeorm';
import { SystemSetting } from './entities/system-setting.entity';
import { AuditService } from '../audit/audit.service';

describe('protected AI configuration settings', () => {
  it.each(['ai.runtime', 'ai.local.runtime'])('rejects generic writes to %s before touching storage', async key => {
    const findOne = jest.fn();
    const service = new SettingsService({findOne} as unknown as Repository<SystemSetting>, {} as AuditService);
    await expect(service.upsert({key,value:'{}'}, {actorId:'synthetic-admin'})).rejects.toThrow('validated administrator');
    expect(findOne).not.toHaveBeenCalled();
  });
});
