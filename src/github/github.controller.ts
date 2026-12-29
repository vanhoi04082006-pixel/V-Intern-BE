import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { Request, Response } from "express";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { Public } from "../common/decorators/public.decorator";
import { RequirePermissions } from "../common/decorators/permissions.decorator";
import { GithubAuthService } from "./github-auth.service";
import { GithubRepositoriesService } from "./github-repositories.service";
import { GithubWebhookService } from './github-webhook.service';
import { PaginationQueryDto } from '../common/pagination/pagination-query.dto';
import { GithubRepositoryAccountService } from './github-repository-account.service';
import { Transform } from 'class-transformer';
import { IsString, Length, Matches } from 'class-validator';
import { parseSealedSuitesText } from '../admin/admin-contracts';

class ConfirmDeliveryDto {
  @IsString() @Matches(/^[a-f0-9]{40}$/i) commitSha!: string;
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString() @Length(20, 3000) evidence!: string;
}

const COOKIE = "vintern_github_state";
@ApiTags("github")
@ApiBearerAuth()
@Controller()
export class GithubController {
  constructor(
    private readonly auth: GithubAuthService,
    private readonly repos: GithubRepositoriesService,
    private readonly config: ConfigService,
    private readonly webhooks: GithubWebhookService,
    private readonly repositoryAccount: GithubRepositoryAccountService,
  ) {}
  private cookieOptions() {
    return {
      httpOnly: true,
      sameSite: "lax" as const,
      secure: this.config.get("NODE_ENV") === "production",
      path: "/api/v1/github",
      maxAge: 600000,
    };
  }
  @Get("github/me") status(@CurrentUser("userId") userId: string) {
    return this.auth.status(userId);
  }
  @Get('github/repository-account')
  @RequirePermissions('settings.read')
  repositoryAccountStatus() { return this.repositoryAccount.status(); }

  @Post('github/repository-account')
  @RequirePermissions('settings.update')
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  selectRepositoryAccount(@CurrentUser('userId') userId: string) { return this.repositoryAccount.select(userId); }
  @Post("github/connect")
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Header("Cache-Control", "no-store")
  async connect(
    @CurrentUser("userId") userId: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.auth.begin(userId);
    response.cookie(COOKIE, result.state, this.cookieOptions());
    return { authorizeUrl: result.authorizeUrl };
  }
  @Get("github/callback")
  @Public()
  async callback(
    @Query("code") code: string,
    @Query("state") state: string,
    @Query("error") error: string | undefined,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    const cookies = request.cookies as Record<string, unknown> | undefined;
    const cookie = cookies?.[COOKIE];
    response.clearCookie(COOKIE, {
      httpOnly: true,
      sameSite: "lax",
      secure: this.config.get("NODE_ENV") === "production",
      path: "/api/v1/github",
    });
    if (
      error ||
      typeof code !== "string" ||
      code.length > 512 ||
      !code ||
      typeof state !== "string"
    )
      throw new BadRequestException(
        "Kết nối GitHub đã hủy hoặc callback không hợp lệ. Hãy quay lại ứng dụng và thử lại.",
      );
    const target = await this.auth.finish(
      code,
      state,
      typeof cookie === "string" ? cookie : "",
    );
    response.redirect(303, target);
  }
  @Delete("github/me") disconnect(@CurrentUser("userId") userId: string) {
    return this.auth.disconnect(userId);
  }
  @Get("sessions/:id/github") statusRepo(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser("userId") userId: string,
  ) {
    return this.repos.status(id, userId);
  }
  @Post("sessions/:id/github/provision")
  @RequirePermissions("sessions.manage")
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  provision(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser("userId") userId: string,
  ) {
    return this.repos.provision(id, userId);
  }
  @Get("sessions/:id/github/delivery")
  @RequirePermissions("tasks.view")
  @Header("Cache-Control", "no-store")
  async delivery(@Param("id", ParseUUIDPipe) id: string, @CurrentUser("userId") userId: string) {
    const { taskContracts, ...delivery } = await this.repos.delivery(id, userId);
    delete delivery.taskVersions;
    const parsed = parseSealedSuitesText(this.config.get<string>('GRADING_SUITES_JSON', '{}'));
    const installed = new Set(parsed.contracts.filter(contract => contract.status === 'active').map(contract => contract.key));
    const runnerConfigured = ['GRADING_RUNNER_URL', 'GRADING_RUNNER_TOKEN', 'GRADING_RUNNER_SIGNING_KEY'].every(key => !!this.config.get<string>(key));
    const missing = taskContracts.filter(task => !task.templateCode || !installed.has(`${task.templateCode}:${task.id.toLowerCase()}`))
      .map(({ code, title }) => ({ code, title }));
    return { ...delivery, grading: { runnerConfigured, missing } };
  }

  @Post("sessions/:id/github/delivery")
  @RequirePermissions("sessions.manage", "tasks.view")
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  confirmDelivery(@Param("id", ParseUUIDPipe) id: string, @CurrentUser("userId") userId: string, @Body() body: ConfirmDeliveryDto) {
    return this.repos.confirmDelivery(id, userId, body.commitSha, body.evidence);
  }
  @Post("sessions/:id/github/invite")
  @RequirePermissions("sessions.manage")
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  invite(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser("userId") userId: string,
  ) {
    return this.repos.invite(id, userId, true);
  }
  @Post('sessions/:id/github/members/:userId/invite')
  @RequirePermissions('sessions.manage')
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  inviteMember(@Param('id', ParseUUIDPipe) id: string, @Param('userId', ParseUUIDPipe) memberId: string, @CurrentUser('userId') actorId: string) {
    return this.repos.invite(id, actorId, true, memberId);
  }
  @Post('sessions/:id/github/reconcile')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  reconcile(@Param('id', ParseUUIDPipe) id: string, @CurrentUser('userId') actorId: string) {
    return this.repos.reconcile(id, actorId);
  }
  @Post('sessions/:id/github/webhook')
  @RequirePermissions('sessions.manage')
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  configureWebhook(@Param('id', ParseUUIDPipe) id: string, @CurrentUser('userId') userId: string) {
    return this.repos.configureWebhook(id, userId);
  }
  @Get('sessions/:id/github/activity')
  async githubActivity(@Param('id', ParseUUIDPipe) id: string, @CurrentUser('userId') userId: string, @Query() query: PaginationQueryDto) {
    await this.repos.status(id, userId);
    return this.webhooks.activity(id, query.page, query.pageSize);
  }
}
