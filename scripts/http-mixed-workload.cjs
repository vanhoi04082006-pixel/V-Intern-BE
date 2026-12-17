/* Round-robin domain composition; all HTTP dispatch/time/ownership guards stay in http-load. */
'use strict';
const {WORKLOADS}=require('./http-load.cjs');
function mixedWorkload(raw){
 if(!Array.isArray(raw)||raw.length<2||raw.length>WORKLOADS.length-1)throw Error('MIXED_WORKLOAD_CONFIGURATION');
 const names=new Set(),children=raw.map(child=>{
  if(!child||typeof child!=='object'||!WORKLOADS.includes(child.name)||child.name==='mixed'||typeof child.run!=='function'||names.has(child.name))throw Error('MIXED_WORKLOAD_CONFIGURATION');
  names.add(child.name);return {name:child.name,run:child.run};
 });
 const claimed=new Set();
 return {name:'mixed',run:async context=>{
  const index=context?.index;if(!Number.isSafeInteger(index)||index<0)throw Error('MIXED_SCENARIO_INDEX');
  if(claimed.has(index))throw Error('MIXED_ALREADY_DISPATCHED');claimed.add(index);
  const child=children[index%children.length];let dispatched=0;
  const dispatch=key=>(...args)=>{dispatched++;if(typeof context[key]!=='function')throw Error('MIXED_BOUNDED_DISPATCHER_UNAVAILABLE');return context[key](...args);};
  await child.run({...context,index:Math.floor(index/children.length),fetch:dispatch('fetch'),fetchJson:dispatch('fetchJson'),fetchCandidateSession:dispatch('fetchCandidateSession')});
  if(!dispatched)throw Error('MIXED_NO_BOUNDED_HTTP');
 }};
}
module.exports={mixedWorkload};
