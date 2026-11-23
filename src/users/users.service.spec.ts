import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Repository } from 'typeorm';
import { ActivityService } from '../audit/activity.service';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { Role } from '../rbac/entities/role.entity';
import { UserRole } from '../rbac/entities/user-role.entity';
import { PermissionsService } from '../rbac/permissions.service';
import { User } from './entities/user.entity';
import { UsersService } from './users.service';

const account = {
  email: 'new-account@example.test',
  username: 'new-account',
  displayName: 'New account',
  password: 'Test-Password-1',
};

function setup() {
  const findRoles = jest.fn().mockResolvedValue([{ id: 'role-1', code: 'intern' }]);
  const authorizeRoles = jest.fn().mockResolvedValue(undefined);
  const notifyUsers = jest.fn().mockResolvedValue({ sent: 1, skipped: 0 });
  const manager = {
    create: jest.fn((_entity: typeof User, fields: Partial<User>) => fields),
    save: jest.fn().mockResolvedValue({ id: 'user-1', ...account, status: 'active' }),
    insert: jest.fn().mockResolvedValue(undefined),
  };
  const transaction = jest.fn(async (work: (em: typeof manager) => unknown) => work(manager));
  const recordAudit = jest.fn().mockResolvedValue(undefined);
  const service = new UsersService(
    { findOne: jest.fn().mockResolvedValue(null), manager: { transaction } } as unknown as Repository<User>,
    { find: findRoles } as unknown as Repository<Role>,
    { record: recordAudit } as unknown as AuditService,
    { record: jest.fn().mockResolvedValue(undefined) } as unknown as ActivityService,
    { notifyUsers } as unknown as NotificationsService,
    { assertGrantableRoles: authorizeRoles } as unknown as PermissionsService,
  );
  return { service, findRoles, authorizeRoles, notifyUsers, transaction, manager, recordAudit };
}

describe('UsersService account creation', () => {
  it('rejects an unknown role before creating the account', async () => {
    const h = setup();
    h.findRoles.mockResolvedValue([]);
    await expect(h.service.create({ ...account, roleCodes: ['unknown'] }, { actorId: 'actor-1' }))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(h.transaction).not.toHaveBeenCalled();
  });

  it('rejects an unauthorized role before creating the account', async () => {
    const h = setup();
    h.authorizeRoles.mockRejectedValue(new ForbiddenException());
    await expect(h.service.create({ ...account, roleCodes: ['intern'] }, { actorId: 'actor-1' }))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(h.transaction).not.toHaveBeenCalled();
  });

  it('saves the user, normalized role grants and welcome notification through one transaction', async () => {
    const h = setup();
    await expect(h.service.create({ ...account, roleCodes: [' INTERN ', 'intern'] }, { actorId: 'actor-1' }))
      .resolves.toMatchObject({ id: 'user-1' });
    expect(h.transaction).toHaveBeenCalledTimes(1);
    expect(h.manager.save).toHaveBeenCalledTimes(1);
    expect(h.manager.insert).toHaveBeenCalledWith(UserRole, [{ userId: 'user-1', roleId: 'role-1' }]);
    expect(h.notifyUsers).toHaveBeenCalledWith(['user-1'], expect.objectContaining({ category: 'system' }), h.manager);
    expect(h.recordAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'user.role_assigned' }));
  });

  it('rejects a new password that bcrypt would truncate', async () => {
    const h = setup();
    await expect(h.service.create({ ...account, password: 'ậ'.repeat(25) }, { actorId: 'actor-1' }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(h.transaction).not.toHaveBeenCalled();
  });
});
