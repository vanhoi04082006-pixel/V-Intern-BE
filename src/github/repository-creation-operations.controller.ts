import { Body,Controller,Get,Header,Param,ParseUUIDPipe,Post,Query } from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { RepositoryCreationOperations } from './repository-creation-operations.service';
@Controller('admin/repository-creation')
export class RepositoryCreationOperationsController{
 constructor(private readonly operations:RepositoryCreationOperations){}
 @Get(':id') @Header('Cache-Control','no-store') @RequirePermissions('settings.read')
 detail(@CurrentUser('userId')actor:string,@Param('id',ParseUUIDPipe)id:string,@Query()query:Record<string,unknown>){return this.operations.detail(actor,id,query);}
 @Post(':id/authorize') @Header('Cache-Control','no-store') @RequirePermissions('settings.update')
 authorize(@CurrentUser('userId')actor:string,@Param('id',ParseUUIDPipe)id:string,@Body()raw:unknown){return this.operations.authorize(actor,id,raw);}
}
