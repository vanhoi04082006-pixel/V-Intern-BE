import { cpus } from 'node:os';
const read=()=>cpus().reduce((sum,cpu)=>({idle:sum.idle+cpu.times.idle,total:sum.total+Object.values(cpu.times).reduce((a,b)=>a+b,0)}),{idle:0,total:0});
/** Host CPU delta, sampled on reads; first read is unknown, never a fabricated 0%. */
export class HostCpuMetrics {
 private prior?:{at:number;idle:number;total:number};private value:number|null=null;
 constructor(private readonly counters=read,private readonly now=Date.now){}
 sample(){const at=this.now();if(this.prior&&at-this.prior.at<1000)return this.value;const next={at,...this.counters()},old=this.prior;this.prior=next;if(!old||next.total<=old.total||next.idle<old.idle){this.value=null;return this.value;}this.value=Math.max(0,Math.min(100,100*(1-(next.idle-old.idle)/(next.total-old.total))));return this.value;}
}
export const hostCpuMetrics=new HostCpuMetrics();
