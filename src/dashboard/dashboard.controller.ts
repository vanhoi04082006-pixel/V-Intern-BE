import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { AcademicSummaryQueryDto, AcademicOverviewQueryDto, SummaryIdsQueryDto } from './academic-query.dto';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { DashboardService } from './dashboard.service';

class TrainingDashboardQuery {
  @IsOptional() @IsUUID() cohortId?: string;
  @IsOptional() @IsString() @MaxLength(24) group?: string;
  @IsOptional() @IsString() @MaxLength(24) filter?: string;
  @IsOptional() @IsString() @MaxLength(120) q?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) page?: number;
}

@Controller('dashboard')
@ApiTags('dashboard')
@ApiBearerAuth()
export class DashboardController {
  constructor(private readonly service: DashboardService) {}

  @Get('catalogs')
  @RequirePermissions('catalogs.read')
  catalogs() { return this.service.catalogs(); }

  @Get('access')
  @RequirePermissions('roles.read','permissions.read','groups.read')
  access() { return this.service.access(); }

  @Get('user-roles')
  @RequirePermissions('users.read','roles.read')
  userRoles(@Query() query:SummaryIdsQueryDto) { return this.service.userRoles(query.ids); }

  @Get('academic')
  @RequirePermissions('sessions.view', 'projects.view')
  academic(@Query() query: AcademicSummaryQueryDto) { return this.service.academic(query.kind, query.ids); }

  @Get('academic-overview')
  @RequirePermissions('sessions.view', 'projects.view')
  academicOverview(@Query() query: AcademicOverviewQueryDto) { return this.service.academicOverview(query.kind); }

  @Get('sprints/:id/burndown')
  @RequirePermissions('tasks.view','sprints.view')
  burndown(@Param('id',ParseUUIDPipe) id:string) { return this.service.burndown(id); }

  @Get('admin')
  @RequirePermissions('users.read', 'roles.read', 'audit.read')
  admin() { return this.service.admin(); }

  @Get('admin/training')
  @RequirePermissions('users.read', 'roles.read', 'audit.read')
  training(@CurrentUser('userId') actorId: string, @Query() query: TrainingDashboardQuery) {
    return this.service.training(actorId, query.cohortId, query.group, query.filter, query.q, query.page);
  }

  @Get('instructor')
  @RequirePermissions('sessions.view', 'tasks.view', 'evaluations.view')
  instructor(@CurrentUser('userId') actorId: string) {
    return this.service.instructor(actorId);
  }
}
