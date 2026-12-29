import { BadRequestException, Body, ConflictException, Controller, Get, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { orientationExample } from './orientation-example';
import { lockActiveAdmin } from '../rbac/active-admin';

const question = z.object({
  text: z.string().trim().min(1).max(300),
  options: z.array(z.string().trim().min(1).max(200)).length(3),
  answer: z.number().int().min(0).max(2),
}).strict().refine(value => new Set(value.options.map(option => option.toLowerCase())).size === 3);
const maxQuestions = 20;
const content = z.object({ rules: z.string().trim().min(1).max(4000), questions: z.array(question).min(1).max(maxQuestions) }).strict();
const submission = z.object({ version: z.number().int().positive(), acknowledged: z.literal(true), answers: z.array(z.number().int().min(0).max(2)).min(1).max(maxQuestions) }).strict();
type Version = { version: number; rules: string; questions: string };
const requiredCorrect = (total: number) => Math.ceil(total * 0.8);

@Controller('orientation')
export class OrientationController {
  constructor(private readonly db: DataSource) {}

  @Get('admin')
  @RequirePermissions('settings.update')
  async admin() {
    const [row]: Version[] = await this.db.query('SELECT TOP(1) version,rules,questions FROM orientation_versions ORDER BY version DESC');
    return row ? { ...row, questions: JSON.parse(row.questions) as z.infer<typeof question>[] } : null;
  }

  @Get('admin/example')
  @RequirePermissions('settings.update')
  example() {
    return orientationExample;
  }

  @Post('admin')
  @RequirePermissions('settings.update')
  async save(@CurrentUser('userId') user: string, @Body() raw: unknown) {
    const value = content.safeParse(raw);
    if (!value.success) throw new BadRequestException('Nhập nội quy và từ 1 đến 20 câu hỏi. Mỗi câu có 3 lựa chọn khác nhau và một đáp án đúng.');
    return this.db.transaction(async em => {
      await lockActiveAdmin(em, user, 'settings.update');
      const [row] = await em.query('INSERT INTO orientation_versions(rules,questions,authorId) OUTPUT inserted.version VALUES(@0,@1,@2)',
        [value.data.rules, JSON.stringify(value.data.questions), user]);
      const version = Number(row.version);
      await em.query("INSERT INTO audit_logs(actorId,action,targetType,targetId,detail) VALUES(@0,'orientation.published','orientation',@1,@2)",
        [user, String(version), JSON.stringify({ version, questions: value.data.questions.length })]);
      return { version };
    });
  }

  @Get('me')
  @RequirePermissions('recruitment.view.own')
  async me(@CurrentUser('userId') user: string) {
    const [row]: Version[] = await this.db.transaction(async em => {
      await em.query(`UPDATE p SET orientationVersion=(SELECT MAX(version) FROM orientation_versions)
        FROM recruitment_profiles p WHERE p.userId=@0 AND p.status='passed' AND p.orientationPending=1 AND p.orientationVersion IS NULL`, [user]);
      return em.query(`SELECT v.version,v.rules,v.questions FROM orientation_versions v JOIN recruitment_profiles p ON p.orientationVersion=v.version
        WHERE p.userId=@0 AND p.status='passed' AND p.orientationPending=1`, [user]);
    });
    if (!row) return null;
    const questions = (JSON.parse(row.questions) as z.infer<typeof question>[]).map(({ text, options }) => ({ text, options }));
    return { version: row.version, rules: row.rules, questions, requiredCorrect: requiredCorrect(questions.length) };
  }

  @Post('me')
  @RequirePermissions('recruitment.view.own')
  @Throttle({ default: { limit: 12, ttl: 60000 } })
  async submit(@CurrentUser('userId') user: string, @Body() raw: unknown) {
    const value = submission.safeParse(raw);
    if (!value.success) throw new BadRequestException('Xác nhận đã đọc nội quy và trả lời đủ câu hỏi của bài.');
    return this.db.transaction(async em => {
      const [profile] = await em.query("SELECT id,orientationVersion FROM recruitment_profiles WITH(UPDLOCK,HOLDLOCK) WHERE userId=@0 AND status='passed' AND orientationPending=1", [user]);
      if (!profile) throw new ConflictException('Bạn đã hoàn thành hoặc chưa đến bước học nội quy.');
      if (profile.orientationVersion !== value.data.version) throw new ConflictException('Hãy mở lại trang nội quy trước khi nộp.');
      const [version]: Version[] = await em.query('SELECT version,rules,questions FROM orientation_versions WHERE version=@0', [value.data.version]);
      if (!version) throw new BadRequestException('Phiên bản nội quy không tồn tại.');
      const questions = JSON.parse(version.questions) as z.infer<typeof question>[];
      if (questions.length !== value.data.answers.length) throw new BadRequestException('Hãy trả lời đủ câu hỏi của phiên bản nội quy đang mở.');
      const correct = questions.filter((item, i) => item.answer === value.data.answers[i]).length;
      const passed = correct >= requiredCorrect(questions.length);
      await em.query('INSERT INTO orientation_attempts(profileId,version,correct) VALUES(@0,@1,@2)', [profile.id, version.version, correct]);
      if (passed) await em.query('UPDATE recruitment_profiles SET orientationPending=0,updatedAt=SYSUTCDATETIME() WHERE id=@0', [profile.id]);
      return { correct, total: questions.length, passed };
    });
  }
}
