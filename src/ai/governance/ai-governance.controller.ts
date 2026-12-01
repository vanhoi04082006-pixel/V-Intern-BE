import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { AiGovernanceService } from './ai-governance.service';

/** Operator-only candidate; the service also checks a freshly resolved admin role and kill switch. */
@Controller('admin/ai-governance')
export class AiGovernanceController {
  constructor(private readonly governance: AiGovernanceService) {}

  @Post('requests')
  @RequirePermissions('settings.update')
  request(@CurrentUser('userId') actor: string, @Body() body: unknown) {
    return this.governance.request(actor, body);
  }

  @Post('requests/:id/review')
  @RequirePermissions('settings.update')
  review(@CurrentUser('userId') actor: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.governance.review(actor, id, body);
  }

  @Put('requests/:id/legal-hold')
  @RequirePermissions('settings.update')
  hold(@CurrentUser('userId') actor: string, @Param('id', ParseUUIDPipe) id: string, @Body('active') active: boolean) {
    return this.governance.hold(actor, id, active);
  }

  @Get('requests/:id/preview')
  @RequirePermissions('settings.read')
  preview(@CurrentUser('userId') actor: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.governance.preview(actor, id);
  }

  @Post('requests/:id/redact')
  @RequirePermissions('settings.update')
  redact(@CurrentUser('userId') actor: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.governance.redact(actor, id);
  }

  @Get('requests/:id/history')
  @RequirePermissions('settings.read')
  history(@CurrentUser('userId') actor: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.governance.history(actor, id);
  }

  @Get('subjects/:subjectId/restore-tombstones')
  @RequirePermissions('settings.read')
  tombstones(@CurrentUser('userId') actor: string, @Param('subjectId', ParseUUIDPipe) subjectId: string) {
    return this.governance.restoreTombstones(actor, subjectId);
  }
}
