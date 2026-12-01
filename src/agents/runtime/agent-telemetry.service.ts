import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AgentStateStore } from './agent-state.store';
import { SafeAgentEventOutbox } from '../telemetry/safe-agent-event.outbox';
export { safeAgentEvent } from '../telemetry/safe-local-agent-event';
const events=['started','model','tool','retrieval','succeeded','failed','cancelled']as const;
type AgentEvent=typeof events[number];
@Injectable()
export class AgentTelemetry{
 private readonly outbox:SafeAgentEventOutbox;
 constructor(state:AgentStateStore,config:ConfigService,@Optional() outbox?:SafeAgentEventOutbox){this.outbox=outbox??new SafeAgentEventOutbox(state,config);}
 async record(runId:string,event:AgentEvent,input:Record<string,unknown>={}){if(!events.includes(event))throw Error('Unsupported Agent telemetry event.');await this.outbox.record(runId,event,input);}
}
