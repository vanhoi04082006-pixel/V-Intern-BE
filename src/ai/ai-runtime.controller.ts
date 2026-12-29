import { Body, Controller, Get, Header, Put } from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { AiRuntimeService } from './ai-runtime.service';
@Controller('admin/ai-configuration')
export class AiRuntimeController {
  constructor(private readonly runtime: AiRuntimeService) {}
  @Get() @RequirePermissions('settings.read') get(@CurrentUser('userId') actor: string) { return this.runtime.get(actor); }
  @Put() @RequirePermissions('settings.update') update(@CurrentUser('userId') actor: string, @Body() input: unknown) { return this.runtime.update(actor, input); }
  @Get('source')
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('settings.read')
  source(@CurrentUser('userId') actor: string) { return this.runtime.getSource(actor); }

  @Put('source')
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('settings.update')
  saveSource(@CurrentUser('userId') actor: string, @Body() input: unknown) { return this.runtime.saveSource(actor, input); }
}
