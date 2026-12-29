import { Controller, Get, Header, Param, ParseUUIDPipe, Post, StreamableFile, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { INTERVIEW_VIDEO_BYTES, InterviewVideoService } from './interview-video.service';
import { SpeechMediaBudgetGuard, SpeechMediaKind } from './speech/speech-media-budget.guard';
import { InterviewConversationService } from './interview-conversation.service';

@Controller('recruitment')
export class InterviewVideoController {
  constructor(private readonly video: InterviewVideoService, private readonly conversations: InterviewConversationService) {}

  @Get('me/interview-video-policy')
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('recruitment.view.own')
  policy() {
    return { enabled: this.video.enabled(), retentionDays: 7 };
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
