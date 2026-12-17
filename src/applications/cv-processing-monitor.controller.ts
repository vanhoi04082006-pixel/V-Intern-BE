import { Body,Controller,Get,Header,Param,Post,Query } from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { CvProcessingMonitor } from './cv-processing-monitor.service';

@Controller('admin/cv-processing')
@RequirePermissions('applications.manage')
export class CvProcessingMonitorController{
 constructor(private readonly monitor:CvProcessingMonitor){}
 @Get() @Header('Cache-Control','no-store') list(@CurrentUser('userId')actor:string,@Query()query:Record<string,unknown>){return this.monitor.list(actor,query);}
 @Get(':id') @Header('Cache-Control','no-store') detail(@CurrentUser('userId')actor:string,@Param('id')id:string,@Query('page')page?:string){return this.monitor.detail(actor,id,page);}
 @Post(':id/retry') @Header('Cache-Control','no-store') retry(@CurrentUser('userId')actor:string,@Param('id')id:string,@Body()body:unknown){return this.monitor.command(actor,id,'retry',body);}
 @Post(':id/cancel') @Header('Cache-Control','no-store') cancel(@CurrentUser('userId')actor:string,@Param('id')id:string,@Body()body:unknown){return this.monitor.command(actor,id,'cancel',body);}
 @Post(':id/priority') @Header('Cache-Control','no-store') priority(@CurrentUser('userId')actor:string,@Param('id')id:string,@Body()body:unknown){return this.monitor.priority(actor,id,body);}
}
