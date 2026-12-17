import { HostCpuMetrics } from './host-cpu-metrics';
it('requires a real delta and handles counter resets without inventing utilization',()=>{
 let time=0,counters={idle:80,total:100};const metrics=new HostCpuMetrics(()=>counters,()=>time);
 expect(metrics.sample()).toBeNull();time=1000;counters={idle:160,total:200};expect(metrics.sample()).toBeCloseTo(20);time=1500;counters={idle:200,total:200};expect(metrics.sample()).toBeCloseTo(20);time=2000;counters={idle:0,total:0};expect(metrics.sample()).toBeNull();
});
