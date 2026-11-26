import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Cho phép khung giờ phỏng vấn sát giờ (demo/booking nhanh):
 *  chuẩn bị tối thiểu 2 phút, gửi thông tin đăng nhập trước 1 phút. */
export class RelaxSlotPreparation1793232300000 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    await queryRunner.query(`
      ALTER TABLE interview_slots DROP CONSTRAINT CK_slot_prepare;
      ALTER TABLE interview_slots ADD CONSTRAINT CK_slot_prepare CHECK (
        minimumPreparationMinutes >= 2 AND minimumPreparationMinutes <= 10080
        AND credentialsLeadMinutes >= 1 AND credentialsLeadMinutes <= minimumPreparationMinutes
      );
    `);
  }

  async down(queryRunner: QueryRunner) {
    await queryRunner.query(`
      -- Keep the relaxed constraint and existing bookings if the old limits would reject any slot.
      -- In that case, roll back the application only and leave this migration recorded.
      IF EXISTS (SELECT 1 FROM interview_slots WITH (TABLOCKX, HOLDLOCK)
                 WHERE minimumPreparationMinutes < 30 OR credentialsLeadMinutes < 5)
        THROW 51031, 'Cannot restore interview slot limits while short-preparation slots exist. Roll back the application only; keep this migration applied.', 1;

      ALTER TABLE interview_slots DROP CONSTRAINT CK_slot_prepare;
      ALTER TABLE interview_slots ADD CONSTRAINT CK_slot_prepare CHECK (
        minimumPreparationMinutes >= 30 AND minimumPreparationMinutes <= 10080
        AND credentialsLeadMinutes >= 5 AND credentialsLeadMinutes <= minimumPreparationMinutes
      );
    `);
  }
}
