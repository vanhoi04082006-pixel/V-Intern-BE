import { CommunicationsModule } from './communications/communications.module';
import { OperationalAlertsModule } from './operations/operational-alerts.module';
import { DomainOperationsModule } from './operations/domain-operations.module';
import { processHttpMetrics } from './common/http-metrics';
import { ApplicationsModule } from './applications/applications.module';
import { GithubModule } from './github/github.module';
import { CareerRolesModule } from './career-roles/career-roles.module';
import { KnowledgeModule } from './knowledge/knowledge.module';
import { AgentsModule } from './agents/agents.module';
import { AdminSystemModule } from './admin/admin-system.module';
import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { SubmissionsModule } from './submissions/submissions.module';
import { TemplatesModule } from './templates/templates.module';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD,APP_INTERCEPTOR } from '@nestjs/core';
import { AiSimulationInterceptor } from './common/ai-simulation.interceptor';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import cookieParser from 'cookie-parser';
import { appConfig, AppConfig } from './config/configuration';
import { databasePool } from './config/database-pool';
import { ENTITIES } from './database/entities';
import { GlobalExceptionFilter } from './common/filters/global-exception.filter';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { PermissionsGuard } from './common/guards/permissions.guard';
import { AuditModule } from './audit/audit.module';
import { AssignmentsModule } from './assignments/assignments.module';
import { AuthModule } from './auth/auth.module';
import { CatalogsModule } from './catalogs/catalogs.module';
import { GroupsModule } from './groups/groups.module';
import { HealthModule } from './health/health.module';
import { InternModule } from './intern/intern.module';
import { NotificationsModule } from './notifications/notifications.module';
import { ProjectsModule } from './projects/projects.module';
import { AiModule } from './ai/ai.module';
import { AiMentorModule } from './ai/mentor/ai-mentor.module';
import { EvaluationAssistanceModule } from './ai/evaluation-assistance/evaluation-assistance.module';
import { AiGenerationModule } from './ai-generation/ai-generation.module';
import { RecommendationsModule } from './ai/recommendations/recommendations.module';
import { RecruitmentModule } from './recruitment/recruitment.module';
import { RbacModule } from './rbac/rbac.module';
import { SessionsModule } from './sessions/sessions.module';
import { SettingsModule } from './settings/settings.module';
import { SprintsModule } from './sprints/sprints.module';
import { TasksModule } from './tasks/tasks.module';
import { UsersModule } from './users/users.module';
import { EvaluationModule } from './evaluation/evaluation.module';
import { PerformanceModule } from './performance/performance.module';
import { KpiModule } from './kpi/kpi.module';
import { VirtualSalaryModule } from './salary/virtual-salary.module';
import { CertificatesModule } from './certificates/certificates.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { ReportsModule } from './reports/reports.module';

@Module({
  imports: [
    OperationalAlertsModule,
    DomainOperationsModule,
    CommunicationsModule,
    ApplicationsModule,
    AdminSystemModule,
    ConfigModule.forRoot({ isGlobal: true, load: [() => appConfig(process.env)] }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (cs: ConfigService) => [
        { ttl: 60_000, limit: Number(cs.get<string>('THROTTLE_LIMIT_PER_MIN', '100')) },
      ],
    }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (cs: ConfigService) => {
        const { name, encrypt, trustServerCertificate, ...connection } = cs.getOrThrow<AppConfig['db']>('db');
        return {
          ...connection,
          type: 'mssql' as const,
          database: name,
          options: { useUTC: true, encrypt, trustServerCertificate },
          entities: ENTITIES,
          synchronize: false,
          migrationsRun: false,
          logging: false,
          ...databasePool(process.env),
        };
      },
    }),
    AuthModule,
    UsersModule,
    RbacModule,
    GroupsModule,
    CatalogsModule,
    CareerRolesModule,
    KnowledgeModule,
    AgentsModule,
    SettingsModule,
    AuditModule,
    NotificationsModule,
    HealthModule,
    // Phase 2 — academic core
    SessionsModule,
    ProjectsModule,
    AssignmentsModule,
    InternModule,
    // Phase 3 — sprint / task core
    SprintsModule,
    TasksModule,
    SubmissionsModule,
    TemplatesModule,
    // Phase 4 — recruitment + AI interview core
    AiModule,
    RecruitmentModule,
    // Phase 5 — evaluation + performance + KPI + virtual salary + certificates
    EvaluationModule,
    PerformanceModule,
    ReportsModule,
    GithubModule,
    KpiModule,
    VirtualSalaryModule,
    CertificatesModule,
    DashboardModule,
    // Phase 6 — AI mentor + AI evaluation assistance + AI recommendations
    // (advisory only — the deterministic domain services stay authoritative)
    AiMentorModule,
    EvaluationAssistanceModule,
    RecommendationsModule,
    AiGenerationModule,
  ],
  providers: [
    { provide: APP_INTERCEPTOR, useClass: AiSimulationInterceptor },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    // Unified error contract lives at MODULE level so EVERY boot (production
    // main.ts AND e2e Test apps) enforces the same response shape — Phase 3.5
    // found e2e apps silently diverging when it was main.ts-only.
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
  ],
})
export class AppModule implements NestModule {
  // cookie-parser at MODULE level for the same parity reason: the refresh
  // endpoint reads req.cookies, which Express never populates by itself.
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(processHttpMetrics.middleware,cookieParser()).forRoutes('*');
  }
}
