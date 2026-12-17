/* Existing Admin dashboard read contract. SQL references are frozen for a bounded read-only phase. */
function dashboardWorkload(raw,reference){
 const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value),keys=['userCount','instructorCount','internCount','activeSessions','aiRunsToday'];
 if(!Array.isArray(raw)||raw.length<1||raw.length>10000||raw.some(row=>!row||!uuid(row.userId)||typeof row.accessToken!=='string'||!row.accessToken||row.accessToken.length>16384)||new Set(raw.map(row=>row.userId.toLowerCase())).size!==raw.length)throw Error('Distinct isolated dashboard sessions required');
 if(!reference||typeof reference!=='object'||keys.some(key=>!Number.isSafeInteger(reference[key])||reference[key]<0))throw Error('SQL dashboard counter references required');
 const sessions=raw.map(row=>({userId:row.userId.toLowerCase(),accessToken:row.accessToken})),expected=Object.fromEntries(keys.map(key=>[key,reference[key]]));
 return {name:'dashboard',run:async({index,fetchJson})=>{
  if(!Number.isSafeInteger(index)||index<0||index>=sessions.length||typeof fetchJson!=='function')throw Error('DASHBOARD_SCENARIO_UNAVAILABLE');
  const session=sessions[index],headers={Authorization:'Bearer '+session.accessToken},principal=await fetchJson('/api/v1/auth/me',{headers});
  if(principal.status!==200||typeof principal.json?.id!=='string'||principal.json.id.toLowerCase()!==session.userId)throw Error('DASHBOARD_PRINCIPAL_CONTRACT');
  const dashboard=await fetchJson('/api/v1/dashboard/admin',{headers});
  if(dashboard.status!==200||!dashboard.json?.metrics||keys.some(key=>dashboard.json.metrics[key]!==expected[key])||typeof dashboard.json.generatedAt!=='string'||!Number.isFinite(Date.parse(dashboard.json.generatedAt)))throw Error('DASHBOARD_SQL_CONTRACT');
 }};
}
module.exports={dashboardWorkload};
