export class AgentTelemetryMetrics{
 private values={exported:0,deliveryFailures:0,sqlFailures:0,droppedCapacity:0,staleAcknowledgements:0,pending:0,oldestLagMs:0};
 increment(key:keyof typeof this.values,value=1){this.values[key]+=value;}
 set(key:keyof typeof this.values,value:number){if(Number.isFinite(value)&&value>=0)this.values[key]=value;}
 snapshot(){return {...this.values};}
}
