import { Body,Controller,Get,Post,Query,ServiceUnavailableException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { randomUUID } from 'node:crypto';
import { AiService } from '../ai.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { AiOperationsService } from './ai-operations.service';
@Controller('admin/ai-operations')
export class AiOperationsController {
 constructor(private readonly operations:AiOperationsService,private readonly ai:AiService){}
 @Get() @RequirePermissions('settings.read') overview(@CurrentUser('userId')actor:string){return this.operations.overview(actor);}
 @Get('local') @RequirePermissions('settings.read') local(@CurrentUser('userId')actor:string){return this.operations.local(actor);}
 @Get('local/jobs') @RequirePermissions('settings.read') localJobs(@CurrentUser('userId')actor:string,@Query()query:Record<string,unknown>){return this.operations.localJobs(actor,query);}
 @Get('jobs') @RequirePermissions('settings.read') jobs(@CurrentUser('userId')actor:string,@Query()query:Record<string,unknown>){return this.operations.jobs(actor,query);}
 @Get('local/configuration') @RequirePermissions('settings.read') configuration(@CurrentUser('userId')actor:string){return this.operations.configuration(actor);}
 @Post('local/configuration') @RequirePermissions('settings.update') saveConfiguration(@CurrentUser('userId')actor:string,@Body()input:unknown){return this.operations.saveConfiguration(actor,input);}
 @Post('local/configuration/check') @RequirePermissions('settings.update') @Throttle({default:{limit:6,ttl:60000}}) checkConfigurationModel(@CurrentUser('userId')actor:string,@Body()input:unknown){return this.operations.checkConfigurationModel(actor,input);}
 @Post('local/control') @RequirePermissions('settings.update') control(@CurrentUser('userId')actor:string,@Body()input:unknown){return this.operations.controlLocal(actor,input);}
 @Post('local/test') @RequirePermissions('settings.update') @Throttle({default:{limit:2,ttl:60000}})
 async test(@CurrentUser('userId')actor:string){
  const state=await this.operations.local(actor);
  if(!['online','simulation'].includes(state.runtime)||state.control?.paused)throw new ServiceUnavailableException('Local AI is unavailable or paused; no controlled inference was dispatched.');
  const result=await this.ai.generateStructuredWithRun({feature:'local-connectivity-check',userId:actor,resourceType:'local_ai_probe',resourceId:randomUUID(),promptVersion:'local-probe-v1',maxRetries:0,
   request:{task:'local-connectivity-check',systemPrompt:'Return a JSON object with ok=true. This is a synthetic connectivity probe, no student data.',input:{synthetic:true},schemaName:'LocalConnectivity',outputSchema:{type:'object',properties:{ok:{const:true}},required:['ok'],additionalProperties:false},modelOptions:{maxOutputTokens:64},validate:(raw:unknown)=>{if(!raw||typeof raw!=='object'||(raw as {ok?:unknown}).ok!==true)throw Error('Probe response invalid.');return {ok:true};}}});
  await this.ai.acceptReadOnlyOutcome(result.run.id);
  return {ok:true,simulated:result.result.provider==='mock',provider:result.result.provider,model:result.result.model,runId:result.run.id,latencyMs:result.result.latencyMs};
 }
}
