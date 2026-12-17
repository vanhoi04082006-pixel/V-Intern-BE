import { Body,Controller,Get,Header,Post,Query } from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { BackupHealthService } from './backup-health.service';

@Controller('admin/backup-operations')
export class BackupHealthController {
  constructor(private readonly operations:BackupHealthService){}
  @Get() @RequirePermissions('settings.read') @Header('Cache-Control','no-store')
  latest(@CurrentUser('userId') actor:string,@Query() query:Record<string,unknown>){return this.operations.latest(actor,query);}
  @Get('history') @RequirePermissions('settings.read') @Header('Cache-Control','no-store')
  history(@CurrentUser('userId') actor:string,@Query() query:Record<string,unknown>){return this.operations.history(actor,query);}
  @Post('acknowledge') @RequirePermissions('settings.update') @Header('Cache-Control','no-store')
  acknowledge(@CurrentUser('userId') actor:string,@Body() body:unknown){return this.operations.acknowledge(actor,body);}
}
