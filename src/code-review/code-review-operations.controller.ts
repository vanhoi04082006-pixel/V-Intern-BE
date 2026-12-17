import {Body,Controller,Get,Header,Param,ParseUUIDPipe,Post,Query} from '@nestjs/common';
import {RequirePermissions} from '../common/decorators/permissions.decorator';
import {CurrentUser} from '../common/decorators/current-user.decorator';
import {CodeReviewOperations} from './code-review-operations.service';
@Controller('admin/code-review-jobs')
export class CodeReviewOperationsController{
 constructor(private readonly operations:CodeReviewOperations){}
 @Get(':id') @Header('Cache-Control','no-store') @RequirePermissions('settings.read')
 detail(@CurrentUser('userId') actor:string,@Param('id',ParseUUIDPipe)id:string,@Query()query:Record<string,unknown>){return this.operations.detail(actor,id,query);}
 @Post(':id/control') @Header('Cache-Control','no-store') @RequirePermissions('settings.update')
 command(@CurrentUser('userId') actor:string,@Param('id',ParseUUIDPipe)id:string,@Body()raw:unknown){return this.operations.command(actor,id,raw);}
}
