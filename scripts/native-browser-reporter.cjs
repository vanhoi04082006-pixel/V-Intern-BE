/* Measured node:test events only. No manufactured Jest/open-handle/snapshot fields. */
module.exports=async function*(source){
 for await(const event of source){
  if(!['test:pass','test:fail','test:plan','test:summary'].includes(event.type))continue;
  const original=event.data,data={};
  for(const key of ['name','nesting','testNumber','file','line','column','count','success','counts','duration_ms','skip','todo'])if(original[key]!==undefined)data[key]=original[key];
  if(original.details){data.details={type:original.details.type,duration_ms:original.details.duration_ms};const error=original.details.error;if(error)data.details.error={code:typeof error.code==='string'?error.code:null,message:String(error.message??'Native test failed').slice(0,8192),stack:String(error.stack??'').slice(0,16384)};}
  yield JSON.stringify({type:event.type,data})+'\n';
 }
};
