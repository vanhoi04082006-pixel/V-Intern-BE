import { Controller,Get } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { AiOperationsService } from './ai-operations.service';
@Controller('admin/ai-operations')
export class AiOperationsController {
 constructor(private readonly operations:AiOperationsService){}
 @Get() @RequirePermissions('settings.read') overview(@CurrentUser('userId')actor:string){return this.operations.overview(actor);}
}
