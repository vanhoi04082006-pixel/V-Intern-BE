import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Req, Res, StreamableFile, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { RecruitmentRateLimit, RecruitmentRateLimitGuard } from '../recruitment-rate-limit.guard';
import { SPEECH_INPUT_BYTES } from './audio-wave';
import { InterviewSpeechService, SpeechUploadFile } from './interview-speech.service';
import { SpeechMediaBudgetGuard, SpeechMediaKind } from './speech-media-budget.guard';

@ApiTags('interview-meeting')
@ApiBearerAuth()
@UseGuards(RecruitmentRateLimitGuard)
@Controller('recruitment/me/interviews/:id/meeting')
export class InterviewSpeechController {
  constructor(private readonly speech: InterviewSpeechService) {}
  @Get('speech-capabilities')
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('recruitment.view.own')
  capabilities(@CurrentUser('userId') user: string, @Param('id', ParseUUIDPipe) id: string) { return this.speech.capabilities(user, id); }
  @Post('transcriptions')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('recruitment.answer.own')
  @RecruitmentRateLimit('interview-chat')
  @ApiConsumes('multipart/form-data')
  @UseGuards(SpeechMediaBudgetGuard)
  @SpeechMediaKind('upload')
  @ApiBody({ schema: { type: 'object', required: ['requestId', 'questionId', 'kind', 'expectedVersion', 'audio'], properties: {
    requestId: { type: 'string', format: 'uuid' }, questionId: { type: 'string', format: 'uuid' }, kind: { type: 'string', enum: ['main', 'follow_up'] },
    expectedVersion: { type: 'integer', minimum: 1, maximum: 2147483646 }, audio: { type: 'string', format: 'binary', description: 'PCM16 mono16kHz WAV, at most180 seconds and6MiB. Processed in memory; not retained as a recording.' },
  } } })
  @UseInterceptors(FileInterceptor('audio', { limits: { fileSize: SPEECH_INPUT_BYTES, files: 1, fields: 4, parts: 6, fieldSize: 128, fieldNameSize: 64, headerPairs: 30 } }))
  async transcribe(@CurrentUser('userId') user: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown,
    @UploadedFile() file: SpeechUploadFile | undefined, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const controller = new AbortController(), closed = () => { if (req.aborted || !res.writableEnded) controller.abort(); };
    req.once('aborted', closed); res.once('close', closed); if (req.aborted) controller.abort();
    try { return await this.speech.transcribe(user, id, body, file, controller.signal); }
    finally { req.removeListener('aborted', closed); res.removeListener('close', closed); }
  }
  @Post('question-speech')
  @UseGuards(SpeechMediaBudgetGuard)
  @SpeechMediaKind('output')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('recruitment.answer.own')
  @RecruitmentRateLimit('interview-chat')
  @ApiBody({ schema: { type: 'object', required: ['requestId', 'questionId', 'kind', 'expectedVersion'], properties: {
    requestId: { type: 'string', format: 'uuid' }, questionId: { type: 'string', format: 'uuid' }, kind: { type: 'string', enum: ['main', 'follow_up'] },
    expectedVersion: { type: 'integer', minimum: 1, maximum: 2147483646 },
  } } })
  async question(@CurrentUser('userId') user: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const controller = new AbortController(), closed = () => { if (req.aborted || !res.writableEnded) controller.abort(); };
    req.once('aborted', closed); res.once('close', closed); if (req.aborted) controller.abort();
    try {
      const output = await this.speech.synthesize(user, id, body, controller.signal);
      res.setHeader('X-Speech-Job-Id', output.jobId); res.setHeader('X-Speech-Prompt-Hash', output.promptHash);
      res.setHeader('X-Speech-Generation', String(output.generation)); res.setHeader('X-Speech-Room-Version', String(output.roomVersion));
      return new StreamableFile(output.audio, { type: 'audio/wav', length: output.audio.length });
    } finally { req.removeListener('aborted', closed); res.removeListener('close', closed); }
  }
}
