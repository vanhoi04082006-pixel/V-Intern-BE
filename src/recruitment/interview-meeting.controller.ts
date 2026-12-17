import { BadRequestException, Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { InterviewMeetingService } from './interview-meeting.service';
import { InterviewMeetingSignalsService } from './interview-meeting-signals.service';
import { InterviewMeetingTurnsService } from './interview-meeting-turns.service';
import { RecruitmentRateLimit, RecruitmentRateLimitGuard } from './recruitment-rate-limit.guard';

@ApiTags('interview-meeting')
@ApiBearerAuth()
@UseGuards(RecruitmentRateLimitGuard)
@Controller('recruitment/me/interviews/:id/meeting')
export class InterviewMeetingController {
  constructor(
    private readonly meetings: InterviewMeetingService,
    private readonly turns: InterviewMeetingTurnsService,
    private readonly signals: InterviewMeetingSignalsService,
  ) {}
  @Get()
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('recruitment.view.own')
  snapshot(@CurrentUser('userId') user: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.meetings.snapshot(user, id);
  }
  @Get('fullscreen-departures')
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('recruitment.view.own')
  fullscreenDepartures(@CurrentUser('userId') user: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.meetings.fullscreenDepartures(user, id);
  }
  @Post('fullscreen-departures')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('recruitment.answer.own')
  reportFullscreenDeparture(@CurrentUser('userId') user: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    if (typeof body !== 'object' || body === null || Object.keys(body).length !== 1 || !('incidentId' in body)
      || typeof body.incidentId !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(body.incidentId)) {
      throw new BadRequestException({ code: 'INTERVIEW_FULLSCREEN_EVENT_INVALID' });
    }
    return this.meetings.fullscreenDepartures(user, id, body.incidentId);
  }
  @Get('signals')
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('recruitment.view.own')
  signalState(@CurrentUser('userId') user: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.signals.state(user, id);
  }
  @Post('signals/consent')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('recruitment.answer.own')
  signalConsent(@CurrentUser('userId') user: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.signals.consent(user, id, body);
  }
  @Post('signals')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('recruitment.answer.own')
  signal(@CurrentUser('userId') user: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.signals.record(user, id, body);
  }
  @Post('commands')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('recruitment.answer.own')
  @RecruitmentRateLimit('interview-chat')
  command(@CurrentUser('userId') user: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.meetings.command(user, id, body);
  }
  @Post('turns')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('recruitment.answer.own')
  @RecruitmentRateLimit('interview-chat')
  draft(@CurrentUser('userId') user: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.turns.draft(user, id, body);
  }
  @Post('turns/:turnId/confirm')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('recruitment.answer.own')
  @RecruitmentRateLimit('interview-chat')
  confirm(@CurrentUser('userId') user: string, @Param('id', ParseUUIDPipe) id: string,
    @Param('turnId', ParseUUIDPipe) turnId: string, @Body() body: unknown) {
    return this.turns.confirm(user, id, turnId, body);
  }
}
