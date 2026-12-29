import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SnapshotKpiTargetPolicy1797321800000 implements MigrationInterface {
  name = 'SnapshotKpiTargetPolicy1797321800000';

  async up(query: QueryRunner) {
    await query.query(`ALTER TABLE kpi_periods ADD targetPolicyJson nvarchar(max) NULL
      CONSTRAINT CK_kpi_period_target_policy CHECK (targetPolicyJson IS NULL OR ISJSON(targetPolicyJson)=1)`);
    await query.query(`ALTER TABLE kpi_metric_results DROP CONSTRAINT CK_kpi_metric_results_code;
      ALTER TABLE kpi_metric_results ADD CONSTRAINT CK_kpi_metric_results_code
        CHECK (metricCode IN ('delivery','quality','timeliness','technical','soft_skills','english'));`);
  }

  async down(query: QueryRunner) {
    await query.query(`IF EXISTS (SELECT 1 FROM kpi_periods WHERE targetPolicyJson IS NOT NULL)
      THROW 51000, 'Configured KPI periods must be preserved.', 1;
      ALTER TABLE kpi_metric_results DROP CONSTRAINT CK_kpi_metric_results_code;
      ALTER TABLE kpi_metric_results ADD CONSTRAINT CK_kpi_metric_results_code
        CHECK (metricCode IN ('delivery','quality','timeliness'));
      ALTER TABLE kpi_periods DROP CONSTRAINT CK_kpi_period_target_policy;
      ALTER TABLE kpi_periods DROP COLUMN targetPolicyJson;`);
  }
}
