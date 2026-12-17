import { BadRequestException } from '@nestjs/common';

export function repositoryAccessFilters(raw:unknown={}){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new BadRequestException('Invalid repository access filters.');
 const input=raw as Record<string,unknown>;
 if(Object.keys(input).some(key=>!['page','pageSize','status','search'].includes(key))||Object.values(input).some(value=>value!==undefined&&typeof value!=='string'))throw new BadRequestException('Invalid repository access filters.');
 const value=(key:string)=>typeof input[key]==='string'&&input[key].trim()?input[key].trim():null;
 const page=value('page')??'1',pageSize=value('pageSize')??'25',status=value('status'),search=value('search');
 if(!/^[1-9]\d{0,6}$/.test(page)||!['10','25','50','100'].includes(pageSize)||status&&!['pending','leased','retry','waiting_user','done','failed','review_required'].includes(status)||search&&search.length>100)throw new BadRequestException('Invalid repository access filters.');
 return {page:Number(page),pageSize:Number(pageSize),status,search:search?'%'+search.replace(/[!%_\[]/g,c=>'!'+c)+'%':null};
}
