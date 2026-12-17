const crypto=require('node:crypto');
const {IntakeAgents}=require('../dist/applications/intake-agents.service');
const contextVersion='coordination-read-only-v1';
async function collectCoordination(input,ai,record,checkpoint=()=>{}){
 if(!input||!/^[a-f0-9]{16}$/.test(input.caseKey??'')||!/^[a-z][a-z0-9_]{1,31}$/.test(input.roleCode??''))throw Error('QUALITY_COORDINATION_INPUT_INVALID');
 const hex=crypto.createHash('sha256').update(contextVersion+input.caseKey).digest('hex'),slotId=`${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-8${hex.slice(17,20)}-${hex.slice(20,32)}`;
 const slots=[{id:slotId,startsAt:new Date('2027-01-11T02:00:00.000Z'),endsAt:new Date('2027-01-11T03:00:00.000Z'),timezone:'Asia/Bangkok',credentialsLeadMinutes:15,minimumPreparationMinutes:30}];
 record.coordinationContext={contextVersion,contextHash:crypto.createHash('sha256').update(JSON.stringify({contextVersion,caseKey:input.caseKey,roleCode:input.roleCode,slots})).digest('hex'),scope:'Synthetic server-supplied slot fixture over the production IntakeAgents coordinate contract only; no SQL capacity, availability validation, booking, credentials or email mutation'};checkpoint();
 record.coordinationOutput=await new IntakeAgents(ai).coordinate('synthetic-qualification',input.caseKey,1,input.roleCode,slots);checkpoint();
}
module.exports={collectCoordination};
