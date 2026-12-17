import { CallHandler,ExecutionContext,Injectable,NestInterceptor } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Response } from 'express';
/** Preserve domain DTOs while making synthetic API/download responses identifiable to clients. */
@Injectable()
export class AiSimulationInterceptor implements NestInterceptor {
 constructor(private readonly config:ConfigService){}
 intercept(context:ExecutionContext,next:CallHandler){
  if(context.getType()==='http'&&this.config.get('AI_PROVIDER')==='mock')context.switchToHttp().getResponse<Response>().setHeader('X-VIntern-AI-Simulation','true');
  return next.handle();
 }
}
