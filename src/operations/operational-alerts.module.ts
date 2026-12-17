import { Body,Controller,Get,Header,Module,Post,Query } from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { RbacModule } from '../rbac/rbac.module';
import { OperationalAlertsService } from './operational-alerts.service';
@Controller('admin/operational-alerts')
class OperationalAlertsController {
 constructor(private readonly alerts:OperationalAlertsService){}
 @Get() @RequirePermissions('settings.read') @Header('Cache-Control','no-store')
 latest(@CurrentUser('userId') actor:string,@Query() query:unknown){return this.alerts.latest(actor,query);}
 @Get('history') @RequirePermissions('settings.read') @Header('Cache-Control','no-store')
 history(@CurrentUser('userId') actor:string,@Query() query:unknown){return this.alerts.history(actor,query);}
 @Post('acknowledge') @RequirePermissions('settings.update') @Header('Cache-Control','no-store')
 acknowledge(@CurrentUser('userId') actor:string,@Body() body:unknown){return this.alerts.acknowledge(actor,body);}
}
@Module({imports:[RbacModule],providers:[OperationalAlertsService],controllers:[OperationalAlertsController],exports:[OperationalAlertsService]})
export class OperationalAlertsModule {}
