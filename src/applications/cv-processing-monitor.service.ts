import { BadRequestException,ForbiddenException,Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { PermissionsService } from '../rbac/permissions.service';
import { cvUuid } from './cv-monitor.policy';
import { cvProcessingLinks,cvProcessingRecord,listCvProcessing } from './cv-processing-monitor.queries';
import { cvProcessingCommand } from './cv-processing-commands';
import { prioritizeCvProcessing } from './cv-processing-priority';

@Injectable()
export class CvProcessingMonitor{
 constructor(private readonly db:DataSource,private readonly permissions:PermissionsService){}
 private async admin(actor:string){if(!await this.permissions.hasRole(actor,'admin'))throw new ForbiddenException();}
 async list(actor:string,query:unknown){await this.admin(actor);return listCvProcessing(this.db,query);}
 async command(actor:string,id:string,action:'retry'|'cancel',raw:unknown){
  await this.admin(actor);
  if(!cvUuid(id))throw new BadRequestException('Invalid CV ID.');
  return cvProcessingCommand(this.db,actor,id,action,raw);
 }
 async priority(actor:string,id:string,raw:unknown){
  await this.admin(actor);
  if(!cvUuid(id))throw new BadRequestException('Invalid CV ID.');
  return prioritizeCvProcessing(this.db,actor,id,raw);
 }
 async detail(actor:string,id:string,page:unknown='1'){
  await this.admin(actor);
  if(!cvUuid(id)||typeof page!=='string'||! /^[1-9]\d{0,6}$/.test(page))throw new BadRequestException('Invalid CV ID or history page.');
  const application=await cvProcessingRecord(this.db,id),links=await cvProcessingLinks(this.db,id,Number(page));
  return {application,businessJob:{source:'cv_applications',id:application.id},links,checkedAt:new Date().toISOString(),historyScope:'History records actual observed transitions. Legacy processing timestamps may be unknown; each history/link stream is independently counted and paged, 25 per stream.'};
 }
}
