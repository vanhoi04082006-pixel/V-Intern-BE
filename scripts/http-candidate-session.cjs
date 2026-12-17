'use strict';
/** The isolated runner is loopback HTTP. Keep this one scoped HttpOnly capability in scenario memory. */
function candidateSessionCookie(headers){
 const values=typeof headers?.getSetCookie==='function'?headers.getSetCookie():[];
 if(!Array.isArray(values)||values.length!==1||typeof values[0]!=='string'||Buffer.byteLength(values[0])>4096||/[\x00-\x1f\x7f]/.test(values[0]))throw Error('LOAD_CANDIDATE_COOKIE_INVALID');
 const parts=values[0].split(';').map(value=>value.trim()),match=/^vintern_candidate=([A-Za-z0-9_-]{43})$/.exec(parts.shift());
 if(!match)throw Error('LOAD_CANDIDATE_COOKIE_INVALID');
 const attributes=new Map();
 for(const item of parts){
  const equal=item.indexOf('='),name=(equal<0?item:item.slice(0,equal)).toLowerCase(),value=equal<0?null:item.slice(equal+1);
  if(!['path','max-age','httponly','samesite','expires'].includes(name)||attributes.has(name))throw Error('LOAD_CANDIDATE_COOKIE_SCOPE');attributes.set(name,value);
 }
 const maximumAge=attributes.get('max-age'),expiry=attributes.get('expires');
 if(attributes.get('path')!=='/api/v1/applications'||attributes.get('httponly')!==null||!attributes.has('httponly')||attributes.get('samesite')?.toLowerCase()!=='lax'||typeof maximumAge!=='string'||!/^\d{1,6}$/.test(maximumAge)||Number(maximumAge)<1||Number(maximumAge)>604800||expiry!==undefined&&(typeof expiry!=='string'||!Number.isFinite(Date.parse(expiry))||Date.parse(expiry)<Date.now()-60000||Date.parse(expiry)>Date.now()+8*86400000))throw Error('LOAD_CANDIDATE_COOKIE_SCOPE');
 return 'vintern_candidate='+match[1];
}
module.exports={candidateSessionCookie};
