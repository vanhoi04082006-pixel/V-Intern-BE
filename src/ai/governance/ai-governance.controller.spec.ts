import 'reflect-metadata';
import { AiGovernanceController } from './ai-governance.controller';
import { PERMISSIONS_KEY } from '../../common/decorators/permissions.decorator';

describe('Governance endpoint permission boundary', () => {
  it.each(['request', 'review', 'hold', 'redact'] as const)('requires settings.update for %s', method => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, AiGovernanceController.prototype[method])).toEqual(['settings.update']);
  });
  it.each(['preview', 'history', 'tombstones'] as const)('requires settings.read for %s', method => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, AiGovernanceController.prototype[method])).toEqual(['settings.read']);
  });
});
