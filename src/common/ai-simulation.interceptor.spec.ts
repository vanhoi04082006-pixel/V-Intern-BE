import { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { of } from 'rxjs';
import { AiSimulationInterceptor } from './ai-simulation.interceptor';
it.each([['mock',true],['ollama',false],['',false]])('marks only explicit mock HTTP output, provider=%s',(provider,marked)=>{
 const setHeader=jest.fn(),context={getType:()=> 'http',switchToHttp:()=>({getResponse:()=>({setHeader})})} as unknown as ExecutionContext,handle=jest.fn().mockReturnValue(of({ok:true}));
 new AiSimulationInterceptor(new ConfigService({AI_PROVIDER:provider})).intercept(context,{handle});expect(handle).toHaveBeenCalledTimes(1);if(marked)expect(setHeader).toHaveBeenCalledWith('X-VIntern-AI-Simulation','true');else expect(setHeader).not.toHaveBeenCalled();
});
