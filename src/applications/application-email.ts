import { BadRequestException } from '@nestjs/common';

// New CV applications only; legacy access and account login keep their contracts.
export const APPLICATION_EMAIL_PATTERN = /^[0-9]{1,64}@lachong\.edu\.vn$/i;
export function applicationEmail(value: string): string {
  if (!APPLICATION_EMAIL_PATTERN.test(value)) throw new BadRequestException({
    code: 'APPLICATION_EMAIL_DOMAIN',
    message: 'Hồ sơ mới cần email mã sinh viên dạng 124001276@lachong.edu.vn.',
  });
  return value.toLowerCase();
}
