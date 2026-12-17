import { Controller, Get, Header, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { InterviewEvaluationOperations } from './interview-evaluation-operations.service';
import { InterviewMeetingSignalsService } from './interview-meeting-signals.service';

@Controller('admin/interview-evaluation-jobs')
export class InterviewEvaluationOperationsController {
  constructor(private readonly operations: InterviewEvaluationOperations, private readonly signals: InterviewMeetingSignalsService) {}
  @Get(':id') @Header('Cache-Control', 'no-store') @RequirePermissions('settings.read')
  detail(@CurrentUser('userId') actor: string, @Param('id', ParseUUIDPipe) id: string, @Query() query: Record<string, unknown>) {
    return this.operations.detail(actor, id, query);
  }
  @Get(':id/meeting-signals') @Header('Cache-Control', 'no-store') @RequirePermissions('settings.read')
  meetingSignals(@CurrentUser('userId') actor: string, @Param('id', ParseUUIDPipe) id: string, @Query() query: Record<string, unknown>) {
    return this.signals.adminTimeline(actor, id, query);
  }
}
