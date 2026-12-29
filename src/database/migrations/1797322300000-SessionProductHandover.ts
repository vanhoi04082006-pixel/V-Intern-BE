import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SessionProductHandover1797322300000 implements MigrationInterface {
  async up(query: QueryRunner): Promise<void> {
    await query.query(`CREATE TABLE session_product_handovers(
      id uniqueidentifier NOT NULL DEFAULT NEWID() PRIMARY KEY,
      sessionId uniqueidentifier NOT NULL REFERENCES internship_sessions(id),
      commitSha char(40) NOT NULL,
      evidence nvarchar(3000) NOT NULL,
      confirmedById uniqueidentifier NULL REFERENCES users(id) ON DELETE SET NULL,
      confirmedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
      CONSTRAINT UQ_session_product_handovers_commit UNIQUE(sessionId,commitSha)
    )`);
  }

  async down(query: QueryRunner): Promise<void> {
    await query.query('DROP TABLE session_product_handovers');
  }
}
