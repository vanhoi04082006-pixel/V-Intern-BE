import { Injectable,OnModuleInit,OnModuleDestroy } from '@nestjs/common';
import { SafeAgentEventOutbox,type ExportLease } from './safe-agent-event.outbox';
import { LangSmithEventTransport } from './langsmith-event.transport';
@Injectable()
export class AgentEventExporter implements OnModuleInit,OnModuleDestroy{
 private busy=false;private stopping=false;private timer?:ReturnType<typeof setInterval>;private current?:{controller:AbortController;row:ExportLease};private work?:Promise<void>;
 constructor(private readonly outbox:SafeAgentEventOutbox,private readonly transport:LangSmithEventTransport){}
 onModuleInit(){if(this.outbox.enabled&&process.env.NODE_ENV!=='test'){this.timer=setInterval(()=>{void this.flushOnce();},this.outbox.options.pollMs);this.timer.unref();}}
 async flushOnce(){if(this.busy||this.stopping||!this.outbox.enabled)return;this.busy=true;this.outbox.observeWorker(1,false,true);this.work=this.flushBatch();await this.work;}
 private async flushBatch(){
  try{for(const row of await this.outbox.claim()){
   if(this.stopping){await this.outbox.release(row);continue;}
   const controller=new AbortController();this.current={controller,row};let timeout:ReturnType<typeof setTimeout>|undefined;
   try{await Promise.race([this.transport.deliver(row,controller.signal),new Promise<never>((_resolve,reject)=>{timeout=setTimeout(()=>{controller.abort();reject(Error('EXPORT_TIMEOUT'));},this.outbox.options.deliveryTimeoutMs);controller.signal.addEventListener('abort',()=>reject(Error('EXPORT_TIMEOUT')),{once:true});})]);
    if(this.stopping)await this.outbox.release(row);else if(await this.outbox.ack(row))this.outbox.metrics.increment('exported');else this.outbox.metrics.increment('staleAcknowledgements');
   }catch(error){if(this.stopping)await this.outbox.release(row);else{const status=error&&typeof error==='object'&&'status'in error?Number(error.status):NaN;const code=controller.signal.aborted?'EXPORT_TIMEOUT':Number.isInteger(status)&&status>=100&&status<600?`HTTP_${status}`:'EXPORT_UNAVAILABLE';await this.outbox.retry(row,code);this.outbox.metrics.increment('deliveryFailures');}}
   finally{clearTimeout(timeout);this.current=undefined;}
  }await this.outbox.refreshMetrics();}catch{this.outbox.metrics.increment('sqlFailures');}finally{this.busy=false;this.outbox.observeWorker(0,this.stopping);}
 }
 async onModuleDestroy(){this.stopping=true;this.outbox.observeWorker(this.busy?1:0,true);if(this.timer)clearInterval(this.timer);this.current?.controller.abort();if(!this.work)return;let timeout:ReturnType<typeof setTimeout>|undefined;try{await Promise.race([this.work,new Promise<void>(resolve=>{timeout=setTimeout(resolve,this.outbox.options.shutdownMs);})]);}finally{clearTimeout(timeout);}}
}
