/* Existing notification polling contract. No SSE/push or delivery-capacity claim. */
function notificationWorkload(raw){
 const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
 if(!Array.isArray(raw)||raw.length<1||raw.length>10000||raw.some(row=>!row||!uuid(row.userId)||!uuid(row.notificationId)||typeof row.accessToken!=='string'||row.accessToken.length<1||row.accessToken.length>16384)||new Set(raw.map(row=>row.userId.toLowerCase())).size!==raw.length||new Set(raw.map(row=>row.notificationId.toLowerCase())).size!==raw.length)throw Error('Distinct isolated notification sessions required');
 const sessions=raw.map(row=>({userId:row.userId.toLowerCase(),notificationId:row.notificationId.toLowerCase(),accessToken:row.accessToken}));
 return {name:'realtime-notifications',run:async({index,fetch,fetchJson})=>{
  if(!Number.isSafeInteger(index)||index<0||index>=sessions.length||typeof fetch!=='function'||typeof fetchJson!=='function')throw Error('NOTIFICATION_SCENARIO_UNAVAILABLE');
  const session=sessions[index],headers={Authorization:'Bearer '+session.accessToken};
  const unread=await fetchJson('/api/v1/notifications/unread-count',{headers});
  if(unread.status!==200||unread.json?.count!==1)throw Error('NOTIFICATION_INITIAL_COUNT');
  const list=await fetchJson('/api/v1/notifications?unread=true&page=1&pageSize=1',{headers}),item=list.json?.data?.[0];
  if(list.status!==200||!Array.isArray(list.json?.data)||list.json.data.length!==1||list.json.meta?.total!==1||typeof item?.id!=='string'||item.id.toLowerCase()!==session.notificationId||typeof item.userId!=='string'||item.userId.toLowerCase()!==session.userId||item.readAt!==null)throw Error('NOTIFICATION_DELIVERY_CONTRACT');
  const marked=await fetch('/api/v1/notifications/'+session.notificationId+'/read',{method:'POST',headers});
  if(marked.status!==204)throw Error('NOTIFICATION_READ_CONTRACT');
  const after=await fetchJson('/api/v1/notifications/unread-count',{headers});
  if(after.status!==200||after.json?.count!==0)throw Error('NOTIFICATION_READBACK_CONTRACT');
 }};
}
module.exports={notificationWorkload};
