import {
  ForbiddenException,
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { EntityManager, IsNull, Repository } from 'typeorm';
import { compare, hash, hashSync } from 'bcryptjs';
import { enforceTemporaryPassword } from './temporary-password.policy';
import { AuditService } from '../audit/audit.service';
import { User } from '../users/entities/user.entity';
import { PermissionsService } from '../rbac/permissions.service';
import { UsersService } from '../users/users.service';
import { SessionUser } from '../common/types/request-principal';
import { RefreshToken } from './entities/refresh-token.entity';
import { AUTH_ERROR_CODES } from './auth.constants';

export interface LoginResult {
  accessToken: string;
  refreshToken: string;
  user: SessionUser;
}

const REFRESH_TOKEN_BYTES = 48;
const BCRYPT_ROUNDS = 10;
// Keep a bcrypt check on the login path even when the email has no match.
const ABSENT_ACCOUNT_HASH = hashSync(randomBytes(32).toString('base64url'), BCRYPT_ROUNDS);
type RefreshOutcome =
  | { user: User; tokenId: string }
  | { code: string; message: string };

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(RefreshToken) private readonly refreshTokens: Repository<RefreshToken>,
    private readonly users: UsersService,
    private readonly jwt: JwtService,
    private readonly permissions: PermissionsService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  private sha256(raw: string): string {
    return createHash('sha256').update(raw).digest('hex');
  }

  async workspaceGuide(userId: string, complete = false) {
    if (complete) {
      await this.refreshTokens.manager.query(`INSERT INTO workspace_guide_completions(userId)
        SELECT @0 WHERE NOT EXISTS(SELECT 1 FROM workspace_guide_completions WITH (UPDLOCK,HOLDLOCK) WHERE userId=@0)`,[userId]);
    }
    const [row] = await this.refreshTokens.manager.query('SELECT completedAt FROM workspace_guide_completions WHERE userId=@0',[userId]);
    return { completedAt: row?.completedAt ?? null };
  }

  private refreshTtlMs(): number {
    const days = Number(this.config.get<string>('REFRESH_TOKEN_TTL_DAYS', '7'));
    return days * 24 * 60 * 60 * 1000;
  }

  private async signAccessToken(user: User): Promise<string> {
    return this.jwt.signAsync({ sub: user.id, email: user.email, av: user.authVersion ?? 0 });
  }

  private static readonly GENERIC_401 = {
    statusCode: 401,
    code: AUTH_ERROR_CODES.INVALID_CREDENTIALS,
    message: 'Email or password is incorrect.',
  };

  async login(
    dto: { email: string; password: string },
    ip: string | null,
    ua: string | null,
  ): Promise<LoginResult> {
    const email = dto.email.trim().toLowerCase();
    const user = await this.users.findByEmail(email);
    const passwordOk = await compare(dto.password, user?.passwordHash ?? ABSENT_ACCOUNT_HASH);

    if (!user || !passwordOk) {
      await this.audit.record({
        actorId: user?.id,
        action: 'auth.login_failed',
        targetType: 'user',
        ip,
        userAgent: ua,
      });
      throw new UnauthorizedException(AuthService.GENERIC_401);
    }

    if (user.status !== 'active') {
      const code =
        user.status === 'locked'
          ? AUTH_ERROR_CODES.ACCOUNT_LOCKED
          : user.status === 'pending'
            ? AUTH_ERROR_CODES.ACCOUNT_PENDING
            : AUTH_ERROR_CODES.ACCOUNT_DELETED;
      await this.audit.record({
        actorId: user.id,
        action: 'auth.login_rejected',
        targetType: 'user',
        targetId: user.id,
        detail: { reason: code },
        ip,
        userAgent: ua,
      });
      throw new ForbiddenException({
        statusCode: 403,
        code,
        message: 'Account is not active.',
      });
    }

    return this.issueSession(user, ip, ua);
  }

  /** New refresh family (login). Rotation continues within a family (refresh). */
  private async issueSession(
    user: User,
    ip: string | null,
    ua: string | null,
  ): Promise<LoginResult> {
    const refreshToken = randomBytes(REFRESH_TOKEN_BYTES).toString('base64url');
    const sessionUser = await this.refreshTokens.manager.transaction(async (em) => {
      const current = await this.findActiveUserForSession(em, user.id);
      if (!current || current.authVersion !== user.authVersion) {
        throw new UnauthorizedException(AuthService.GENERIC_401);
      }
      enforceTemporaryPassword(current, true);
      await em.insert(RefreshToken, {
        userId: current.id,
        tokenHash: this.sha256(refreshToken),
        familyId: randomUUID(),
        expiresAt: new Date(Date.now() + this.refreshTtlMs()),
        createdByIp: ip,
        userAgent: ua,
      });
      return current;
    });
    await this.users.touchLastLogin(user.id);
    await this.audit.record({
      actorId: user.id,
      action: 'auth.login',
      targetType: 'user',
      targetId: user.id,
      ip,
      userAgent: ua,
    });
    return {
      accessToken: await this.signAccessToken(sessionUser),
      refreshToken,
      user: await this.permissions.buildPrincipal(sessionUser),
    };
  }

  /** Serialize session creation with credential/status updates before writing refresh tokens. */
  private findActiveUserForSession(em: EntityManager, id: string): Promise<User | null> {
    return em.findOne(User, { where: { id, status: 'active' }, lock: { mode: 'pessimistic_write' } });
  }

  /**
   * Refresh with ROTATION + FAMILY REUSE DETECTION (improvement over the raw
   * snapshot which had rotation only):
   * - unknown token            → 401 REFRESH_INVALID
   * - revoked token (replay)   → revoke ENTIRE family → 401 REFRESH_REUSE
   * - expired token            → 401 REFRESH_EXPIRED
   * - valid token              → old revoked + replacedById set, new token
   *                              issued in the SAME family (transactional)
   */
  async refresh(
    rawToken: string,
    ip: string | null,
    ua: string | null,
  ): Promise<LoginResult> {
    const tokenHash = this.sha256(rawToken);
    const hint = await this.refreshTokens.findOne({ where: { tokenHash } });
    if (!hint)
      throw this.refreshError(
        AUTH_ERROR_CODES.REFRESH_INVALID,
        "Refresh token is not recognized.",
      );

    const newRaw = randomBytes(REFRESH_TOKEN_BYTES).toString("base64url");
    const outcome =
      await this.refreshTokens.manager.transaction<RefreshOutcome>(
        async (em) => {
          await this.lockRefreshFamily(em, hint.familyId);
          const user = await this.findActiveUserForSession(em, hint.userId);
          // The pre-transaction lookup identifies the lock only. Validate fresh SQL state
          // after acquiring it; rotation, replay and logout share this family lock.
          const existing = await em.findOne(RefreshToken, {
            where: { tokenHash },
          });
          if (!existing)
            return {
              code: AUTH_ERROR_CODES.REFRESH_INVALID,
              message: "Refresh token is not recognized.",
            };
          if (existing.revokedAt !== null) {
            await em.update(
              RefreshToken,
              { familyId: existing.familyId, revokedAt: IsNull() },
              { revokedAt: new Date() },
            );
            return {
              code: AUTH_ERROR_CODES.REFRESH_REUSE,
              message:
                "Refresh token was already used. Session family revoked.",
            };
          }
          if (existing.expiresAt.getTime() <= Date.now()) {
            await em.update(RefreshToken, existing.id, {
              revokedAt: new Date(),
            });
            return {
              code: AUTH_ERROR_CODES.REFRESH_EXPIRED,
              message: "Refresh token expired.",
            };
          }
          if (!user || user.mustChangePassword && (!user.temporaryPasswordExpiresAt || user.temporaryPasswordExpiresAt <= new Date())) {
            await em.update(
              RefreshToken,
              { familyId: existing.familyId, revokedAt: IsNull() },
              { revokedAt: new Date() },
            );
            return {
              code: AUTH_ERROR_CODES.ACCOUNT_UNAVAILABLE,
              message: "Account is not available.",
            };
          }
          const created = await em.save(
            em.create(RefreshToken, {
              userId: user.id,
              tokenHash: this.sha256(newRaw),
              familyId: existing.familyId,
              expiresAt: new Date(Date.now() + this.refreshTtlMs()),
              createdByIp: ip,
              userAgent: ua,
            }),
          );
          await em.update(RefreshToken, existing.id, {
            revokedAt: new Date(),
            replacedById: created.id,
          });
          return { user, tokenId: created.id };
        },
      );
    // Throw only after commit so replay/expiry revocations are not rolled back.
    if ("code" in outcome) {
      if (outcome.code === AUTH_ERROR_CODES.REFRESH_REUSE) {
        await this.audit.record({
          actorId: hint.userId,
          action: "auth.refresh_reuse_detected",
          targetType: "refresh_token",
          targetId: hint.familyId,
          detail: { familyId: hint.familyId },
          ip,
          userAgent: ua,
        });
      }
      throw this.refreshError(outcome.code, outcome.message);
    }
    await this.audit.record({
      actorId: outcome.user.id,
      action: "auth.refresh",
      targetType: "refresh_token",
      targetId: outcome.tokenId,
      detail: { familyId: hint.familyId },
      ip,
      userAgent: ua,
    });
    return {
      accessToken: await this.signAccessToken(outcome.user),
      refreshToken: newRaw,
      user: await this.permissions.buildPrincipal(outcome.user),
    };
  }

  private refreshError(code: string, message: string): UnauthorizedException {
    return new UnauthorizedException({ statusCode: 401, code, message });
  }

  async changePassword(userId: string, currentPassword: string, newPassword: string) {
    if (Buffer.byteLength(newPassword, 'utf8') > 72 || newPassword.length < 12 || !newPassword.trim() || currentPassword === newPassword) throw new BadRequestException('Mật khẩu mới cần 12–72 ký tự, tối đa 72 byte và khác mật khẩu cũ.');
    const user = await this.users.findActiveById(userId);
    if (!user || !await compare(currentPassword, user.passwordHash)) throw new UnauthorizedException(AuthService.GENERIC_401);
    enforceTemporaryPassword(user, true);
    const nextHash = await hash(newPassword, BCRYPT_ROUNDS);
    await this.refreshTokens.manager.transaction(async em => {
      const changed = await em.query('UPDATE users SET passwordHash=@1,mustChangePassword=0,temporaryPasswordExpiresAt=NULL,authVersion=authVersion+1,updatedAt=SYSUTCDATETIME() OUTPUT inserted.id WHERE id=@0 AND passwordHash=@2 AND authVersion=@3 AND status=\'active\'', [userId, nextHash, user.passwordHash, user.authVersion]);
      if (!changed.length) throw new ConflictException('Phiên xác thực đã thay đổi. Hãy đăng nhập lại.');
      await em.update(RefreshToken, { userId, revokedAt: IsNull() }, { revokedAt: new Date() });
    });
    await this.audit.record({ actorId: userId, action: 'auth.password_changed', targetType: 'user', targetId: userId });
    return { changed: true };
  }

  private async lockRefreshFamily(
    em: EntityManager,
    familyId: string,
  ): Promise<void> {
    const rows: Array<{ result: number }> = await em.query(
      "DECLARE @result int; EXEC @result=sys.sp_getapplock @Resource=@0, @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=10000; SELECT @result AS result;",
      ["vintern:refresh:" + familyId.toLowerCase()],
    );
    if (!rows.length || rows[0].result < 0) {
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: "SESSION_BUSY",
        message: "Session is temporarily unavailable. Please retry.",
      });
    }
  }

  async logout(
    rawToken: string | null,
    actorId: string | null,
    ip: string | null,
    ua: string | null,
  ): Promise<void> {
    if (rawToken) {
      const tokenHash = this.sha256(rawToken);
      const existing = await this.refreshTokens.findOne({
        where: { tokenHash },
      });
      if (existing) {
        await this.refreshTokens.manager.transaction(async (em) => {
          await this.lockRefreshFamily(em, existing.familyId);
          // A cookie that was rotated in flight still identifies the session to end.
          await em.update(
            RefreshToken,
            { familyId: existing.familyId, revokedAt: IsNull() },
            { revokedAt: new Date() },
          );
        });
      }
    }
    if (actorId) {
      await this.audit.record({
        actorId,
        action: "auth.logout",
        targetType: "user",
        targetId: actorId,
        ip,
        userAgent: ua,
      });
    }
  }

  /** Fresh principal from the DB on every call (never from the JWT). */
  async me(userId: string): Promise<SessionUser> {
    const user = await this.users.findActiveById(userId);
    if (!user) {
      throw new UnauthorizedException({
        statusCode: 401,
        code: AUTH_ERROR_CODES.ACCOUNT_UNAVAILABLE,
        message: 'Account is no longer active.',
      });
    }
    return this.permissions.buildPrincipal(user);
  }
}
