import { Module } from "@nestjs/common";
import { AgentStateStore } from "./runtime/agent-state.store";
import { AgentTelemetry } from "./runtime/agent-telemetry.service";
import { SafeAgentEventOutbox } from './telemetry/safe-agent-event.outbox';
import { LangSmithEventTransport } from './telemetry/langsmith-event.transport';
import { AgentEventExporter } from './telemetry/agent-event-exporter';
import { DomainOperationsModule } from '../operations/domain-operations.module';
@Module({
  imports: [DomainOperationsModule],
  providers: [AgentStateStore, AgentTelemetry,SafeAgentEventOutbox,LangSmithEventTransport,AgentEventExporter],
  exports: [AgentStateStore, AgentTelemetry,SafeAgentEventOutbox],
})
export class AgentPersistenceModule {}
