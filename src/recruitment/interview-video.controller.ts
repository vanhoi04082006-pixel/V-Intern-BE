import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Patch, Post, Req, StreamableFile, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { IsBoolean } from 'class-validator';
import type { Request } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { INTERVIEW_VIDEO_BYTES, InterviewVideoService } from './interview-video.service';
import { SpeechMediaBudgetGuard, SpeechMediaKind } from './speech/speech-media-budget.guard';
import { InterviewConversationService } from './interview-conversation.service';
import { clientIp, userAgent } from '../common/types/request-info';
import { INTERVIEW_FRAMING_SETTING, SettingsService } from '../settings/settings.service';

class MeetingFramingDto {
  @IsBoolean()
  requireVisibleHands!: boolean;
}

@Controller('recruitment')
export class InterviewVideoController {
  constructor(private readonly video: InterviewVideoService, private readonly conversations: InterviewConversationService,
    private readonly settings: SettingsService) {}

  @Get('me/interview-video-policy')
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('recruitment.view.own')
  async policy() {
    return { enabled: this.video.enabled(), retentionDays: 7, ...await this.framingPolicy() };
  }

  @Get('meeting-observation-policy')
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('settings.read')
  async framingPolicy() {
    return { requireVisibleHands: await this.settings.get(INTERVIEW_FRAMING_SETTING) === 'true' };
  }

  @Patch('meeting-observation-policy')
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('settings.update')
  async updateFraming(@CurrentUser('userId') actorId: string, @Body() dto: MeetingFramingDto, @Req() req: Request) {
    await this.settings.upsert({ key: INTERVIEW_FRAMING_SETTING, value: String(dto.requireVisibleHands) },
      { actorId, ip: clientIp(req), userAgent: userAgent(req) });
    return { requireVisibleHands: dto.requireVisibleHands };
  }

  @Post('me/interviews/:sessionId/video/:segmentId')
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('recruitment.answer.own')
  @UseGuards(SpeechMediaBudgetGuard)
  @SpeechMediaKind('upload')
  @UseInterceptors(FileInterceptor('video', { limits: { fileSize: INTERVIEW_VIDEO_BYTES, files: 1, fields: 0, parts: 2 } }))
  segment(@CurrentUser('userId') actor: string, @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Param('segmentId', ParseUUIDPipe) segmentId: string, @UploadedFile() file?: { buffer: Buffer }) {
    return this.video.save(actor, sessionId, segmentId, file?.buffer);
  }

  @Get('candidates/:candidateId/interview-videos')
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('recruitment.view')
  list(@CurrentUser('userId') actor: string, @Param('candidateId', ParseUUIDPipe) candidateId: string) {
    return this.video.list(actor, candidateId);
  }

  @Get('candidates/:candidateId/interview-videos/:sessionId/transcript')
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('recruitment.view')
  async transcript(@CurrentUser('userId') actor: string, @Param('candidateId', ParseUUIDPipe) candidateId: string,
    @Param('sessionId', ParseUUIDPipe) sessionId: string) {
    await this.video.authorizeTranscript(actor, candidateId, sessionId);
    const conversation = await this.conversations.view(candidateId, sessionId);
    return { messages: conversation.messages.map(({ role, content }) => ({ role, content })) };
  }

  @Get('candidates/:candidateId/interview-videos/:sessionId/:segmentId')
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('recruitment.view')
  @UseGuards(SpeechMediaBudgetGuard)
  @SpeechMediaKind('output')
  @Header('X-Content-Type-Options', 'nosniff')
  async media(@CurrentUser('userId') actor: string, @Param('candidateId', ParseUUIDPipe) candidateId: string,
    @Param('sessionId', ParseUUIDPipe) sessionId: string, @Param('segmentId', ParseUUIDPipe) segmentId: string) {
    const bytes = await this.video.read(actor, candidateId, sessionId, segmentId);
    return new StreamableFile(bytes, { type: 'application/octet-stream', length: bytes.length, disposition: 'attachment; filename="interview.webm"' });
  }
}
