import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOneOptions, In, IsNull, Repository } from 'typeorm';
import { hash } from 'bcryptjs';
import { User, UserStatus } from './entities/user.entity';
import { Role } from '../rbac/entities/role.entity';
import { UserRole } from '../rbac/entities/user-role.entity';
import { ActivityService } from '../audit/activity.service';
import { AuditService } from '../audit/audit.service';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { isUniqueViolation } from '../common/utils/db-errors';
import { PermissionsService } from '../rbac/permissions.service';
import { toUserResponse, UserResponse } from './user-response';
import { NotificationsService } from '../notifications/notifications.service';

export interface ActorContext {
  actorId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}

const BCRYPT_ROUNDS = 10;

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(Role) private readonly roles: Repository<Role>,
    private readonly audit: AuditService,
    private readonly activity: ActivityService,
    private readonly notifications: NotificationsService,
    private readonly permissions: PermissionsService,
  ) {}

  /** Used by JwtAuthGuard on EVERY request — only active accounts pass. */
  async findActiveById(id: string): Promise<User | null> {
    if (!id) return null;
    return this.users.findOne({ where: { id, status: 'active' } });
  }

  async findByEmail(email: string): Promise<User | null> {
    return this.users.findOne({ where: { email } });
  }

  async touchLastLogin(id: string): Promise<void> {
    await this.users.update(id, { lastLoginAt: new Date() });
  }

  async list(q: {
    page: number;
    pageSize: number;
    q?: string;
    status?: UserStatus;
    roleCode?: string;
  }): Promise<{ items: UserResponse[]; total: number }> {
    const qb = this.users.createQueryBuilder('u');
    if (q.q && q.q.length > 0) {
      const term = `%${q.q}%`;
      qb.andWhere('(u.email LIKE :term OR u.username LIKE :term OR u.displayName COLLATE Vietnamese_100_CI_AI LIKE :term)', { term });
    }
    if (q.status) qb.andWhere('u.status = :status', { status: q.status });
    if (q.roleCode) qb.andWhere(`(EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.roleId WHERE ur.userId=u.id AND r.code=:roleCode) OR EXISTS (SELECT 1 FROM group_members gm JOIN group_roles gr ON gr.groupId=gm.groupId JOIN roles r ON r.id=gr.roleId WHERE gm.userId=u.id AND r.code=:roleCode))`, { roleCode: q.roleCode });
    qb.orderBy('u.createdAt', 'DESC')
      .addOrderBy('u.id', 'DESC')
      .skip((q.page - 1) * q.pageSize)
      .take(q.pageSize);
    const [items, total] = await qb.getManyAndCount();
    return { items: items.map(toUserResponse), total };
  }

  async getOne(id: string): Promise<User> {
    return this.requireUser(this.users, { where: { id } });
  }

  private async requireUser(repository: Repository<User>, options: FindOneOptions<User>): Promise<User> {
    const user = await repository.findOne(options);
    if (!user) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'USER_NOT_FOUND',
        message: 'User not found.',
      });
    }
    return user;
  }

  async create(
    input: { email: string; username: string; displayName: string; password: string; roleCodes?: string[] },
    ctx: ActorContext,
  ): Promise<UserResponse> {
    const email = input.email.trim().toLowerCase();
    if (Buffer.byteLength(input.password, 'utf8') > 72) {
      throw new BadRequestException('Password must be at most 72 UTF-8 bytes.');
    }
    const existing = await this.users.findOne({ where: [{ email }, { username: input.username }] });
    if (existing) {
      throw new ConflictException({
        statusCode: 409,
        code: existing.email === email ? 'EMAIL_TAKEN' : 'USERNAME_TAKEN',
        message:
          existing.email === email
            ? 'Email is already registered.'
            : 'Username is already taken.',
      });
    }

    const roles = await this.resolveCreationRoles(input.roleCodes ?? [], ctx);
    const passwordHash = await hash(input.password, BCRYPT_ROUNDS);
    const user = await this.users.manager.transaction(async (em) => {
      let created: User;
      try {
        created = await em.save(em.create(User, {
          email,
          username: input.username,
          displayName: input.displayName,
          passwordHash,
          status: 'active',
        }));
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new ConflictException({
            statusCode: 409,
            code: 'CONFLICT',
            message: 'Email or username already exists.',
          });
        }
        throw err;
      }
      if (roles.length > 0) {
        await em.insert(UserRole, roles.map((role) => ({ userId: created.id, roleId: role.id })));
      }
      await this.notifications.notifyUsers([created.id], {
        type: 'system',
        title: 'Chào mừng đến V-Intern',
        body: 'Tài khoản của bạn đã được quản trị viên tạo. Hãy đổi mật khẩu sau lần đăng nhập đầu tiên.',
        category: 'system',
      }, em);
      return created;
    });
    if (roles.length > 0) {
      await this.audit.record({
        actorId: ctx.actorId ?? null,
        action: 'user.role_assigned',
        targetType: 'user',
        targetId: user.id,
        detail: { roles: roles.map((role) => role.code) },
        ip: ctx.ip,
        userAgent: ctx.userAgent,
      });
    }
    await this.audit.record({
      actorId: ctx.actorId ?? null,
      action: 'user.created',
      targetType: 'user',
      targetId: user.id,
      detail: { email, username: user.username },
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
    await this.activity.record({
      actorId: ctx.actorId ?? null,
      module: 'users',
      action: 'user.created',
      targetType: 'user',
      targetId: user.id,
      summary: `Tạo người dùng ${user.displayName}`,
    });
    return toUserResponse(user);
  }

  async update(
    id: string,
    input: { displayName?: string; username?: string },
    ctx: ActorContext,
  ): Promise<UserResponse> {
    const user = await this.getOne(id);
    const patch: Partial<User> = {};
    if (input.displayName !== undefined) patch.displayName = input.displayName;
    if (input.username !== undefined && input.username !== user.username) {
      patch.username = input.username;
    }
    if (Object.keys(patch).length > 0) {
      try {
        await this.users.update(id, patch);
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new ConflictException({
            statusCode: 409,
            code: 'USERNAME_TAKEN',
            message: 'Username is already taken.',
          });
        }
        throw err;
      }
      await this.audit.record({
        actorId: ctx.actorId ?? null,
        action: 'user.updated',
        targetType: 'user',
        targetId: id,
        detail: patch,
        ip: ctx.ip,
        userAgent: ctx.userAgent,
      });
    }
    return toUserResponse(await this.getOne(id));
  }

  async setStatus(id: string, status: UserStatus, ctx: ActorContext): Promise<UserResponse> {
    if (ctx.actorId === id && status !== 'active') {
      throw new ConflictException({
        statusCode: 400,
        code: 'SELF_LOCK_FORBIDDEN',
        message: 'You cannot lock or delete your own account.',
      });
    }
    const user = await this.users.manager.transaction(async (em) => {
      const current = await this.requireUser(em.getRepository(User), { where: { id }, lock: { mode: 'pessimistic_write' } });
      if (current.status !== status) {
        await em.update(User, id, { status, authVersion: current.authVersion + 1 });
        await em.update(RefreshToken, { userId: id, revokedAt: IsNull() }, { revokedAt: new Date() });
      }
      return current;
    });
    const from = user.status;
    await this.audit.record({
      actorId: ctx.actorId ?? null,
      action: 'user.status_changed',
      targetType: 'user',
      targetId: id,
      detail: { from, to: status },
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
    await this.activity.record({
      actorId: ctx.actorId ?? null,
      module: 'users',
      action: 'user.status_changed',
      targetType: 'user',
      targetId: id,
      summary: `${user.displayName}: ${from} → ${status}`,
    });
    return toUserResponse(await this.getOne(id));
  }

  private async resolveCreationRoles(roleCodes: string[], ctx: ActorContext): Promise<Role[]> {
    // Normalize BEFORE lookup: codes are lowercase by convention; casing or
    // padding must not bypass (' Admin ' resolves to admin, still gated below).
    const wanted = [...new Set(roleCodes.map((c) => c.trim().toLowerCase()).filter((c) => c.length > 0))];
    if (wanted.length === 0) return [];
    const roleEntities = await this.roles.find({ where: { code: In(wanted) } });
    const found = new Set(roleEntities.map((r) => r.code));
    const unknown = wanted.filter((c) => !found.has(c));
    if (unknown.length > 0) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'ROLE_NOT_FOUND',
        message: `Unknown role(s): ${unknown.join(', ')}.`,
      });
    }
    // P0 BE-001: grant policy — actor may only convey permissions they hold.
    await this.permissions.assertGrantableRoles(ctx.actorId, roleEntities);
    return roleEntities;
  }
}
