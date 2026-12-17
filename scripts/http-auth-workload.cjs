/* Synthetic fixture credentials stay inside one bounded scenario; no mutation retry. */
function authenticationWorkload(raw){
 if(!Array.isArray(raw)||raw.length<1||raw.length>10000||raw.some(account=>!account||typeof account.email!=='string'||!/^[A-Za-z0-9._+-]+@fixture\.invalid$/.test(account.email)||typeof account.password!=='string'||account.password.length<8||account.password.length>128||typeof account.userId!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(account.userId)))throw Error('Synthetic isolated auth accounts required');
 const accounts=raw.map(account=>({...account}));
 return {name:'registration-authentication',run:async({fetchJson,index})=>{
  if(!Number.isSafeInteger(index)||index<0||index>=accounts.length||typeof fetchJson!=='function')throw Error('AUTH_SCENARIO_ACCOUNT_UNAVAILABLE');
  const account=accounts[index],login=await fetchJson('/api/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:account.email,password:account.password})});
  if(login.status!==200||typeof login.json?.accessToken!=='string'||login.json.accessToken.length<1||login.json.accessToken.length>16384||login.json.user?.id?.toLowerCase()!==account.userId.toLowerCase())throw Error('AUTH_LOGIN_CONTRACT');
  const current=await fetchJson('/api/v1/auth/me',{headers:{Authorization:'Bearer '+login.json.accessToken}});
  if(current.status!==200||current.json?.id?.toLowerCase()!==account.userId.toLowerCase())throw Error('AUTH_PRINCIPAL_CONTRACT');
 }};
}
module.exports={authenticationWorkload};
