import { Body, Controller, Get, Header, Post, Query } from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { DomainWorkerOperations } from './domain-worker-operations.service';

@Controller('admin/domain-operations')
export class DomainWorkerOperationsController {
  constructor(private readonly operations: DomainWorkerOperations) {}
  @Get() @RequirePermissions('settings.read') @Header('Cache-Control', 'no-store')
  list(@CurrentUser('userId') actor: string, @Query() query: Record<string, unknown>) { return this.operations.list(actor, query); }
  @Get('history') @RequirePermissions('settings.read') @Header('Cache-Control', 'no-store')
  history(@CurrentUser('userId') actor: string, @Query() query: Record<string, unknown>) { return this.operations.history(actor, query); }
  @Post('control') @RequirePermissions('settings.update') @Header('Cache-Control', 'no-store')
  command(@CurrentUser('userId') actor: string, @Body() body: unknown) { return this.operations.command(actor, body); }
}
