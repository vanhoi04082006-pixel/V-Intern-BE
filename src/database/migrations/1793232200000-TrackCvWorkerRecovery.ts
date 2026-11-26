import { MigrationInterface, QueryRunner } from "typeorm";

export class TrackCvWorkerRecovery1793232200000 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    await queryRunner.query(`
      ALTER TABLE cv_applications ADD
        workerAttempts int NOT NULL CONSTRAINT DF_cv_worker_attempts DEFAULT 0,
        matchContextHash char(64) NULL
    `);
  }

  async down(queryRunner: QueryRunner) {
    await queryRunner.query(`
      ALTER TABLE cv_applications DROP CONSTRAINT DF_cv_worker_attempts;
      ALTER TABLE cv_applications DROP COLUMN workerAttempts, matchContextHash;
    `);
  }
}
