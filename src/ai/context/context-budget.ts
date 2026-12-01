export interface ContextMessage{role:'user'|'assistant';content:string;sequence?:number}
/** UTF8 serialized bytes are a conservative admission unit, never a model tokenizer or PDF billing promise. */
export const estimatedInputUnits=(value:unknown)=>Buffer.byteLength(JSON.stringify(value),'utf8');
export function boundedHistory(rows:readonly ContextMessage[],beforeSequence:number,budget:number){
 if(!Number.isSafeInteger(budget)||budget<64||budget>1000000)throw Error('Invalid history context budget');
 const eligible=rows.filter(r=>r.sequence===undefined||r.sequence<beforeSequence),messages:ContextMessage[]=[];let truncated=eligible.length!==rows.length;
 for(const row of [...eligible].reverse()){
  const safe={role:row.role,content:row.content,...(row.sequence!==undefined?{sequence:row.sequence}:{})};
  if(estimatedInputUnits([safe,...messages])<=budget){messages.unshift(safe);continue;}
  const points=Array.from(row.content);let low=0,high=points.length;
  while(low<high){const mid=Math.ceil((low+high)/2);if(estimatedInputUnits([{...safe,content:points.slice(0,mid).join('')},...messages])<=budget)low=mid;else high=mid-1;}
  if(low>0)messages.unshift({...safe,content:points.slice(0,low).join('')});truncated=true;break;
 }
 return {messages,estimatedUnits:estimatedInputUnits(messages),truncated,unit:'utf8_serialized_bytes_estimate' as const};
}
