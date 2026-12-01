import {Body,Controller,Get,Post} from '@nestjs/common';
import {CurrentUser} from '../../common/decorators/current-user.decorator';
import {RequirePermissions} from '../../common/decorators/permissions.decorator';
import {AiAccountingService} from './ai-accounting.service';
@Controller('admin/ai-accounting')
export class AiAccountingController{
 constructor(private readonly service:AiAccountingService){}
 @Get('unknown') @RequirePermissions('settings.read') unknown(@CurrentUser('userId')actor:string){return this.service.unknown(actor);}
 @Post('reconcile') @RequirePermissions('settings.update') reconcile(@CurrentUser('userId')actor:string,@Body()body:unknown){return this.service.reconcile(actor,body);}
}
