import {BlockList,isIP,type LookupFunction} from 'node:net';
import {lookup as systemLookup,type LookupAddress} from 'node:dns';
import {AiEndpointDeniedError,AiEndpointNotSentError} from '../ai-errors';

export type OllamaResolver=(hostname:string)=>Promise<LookupAddress[]>;
const lookupAll:OllamaResolver=hostname=>new Promise((resolve,reject)=>systemLookup(hostname,{all:true,verbatim:true},(error,addresses)=>error?reject(error):resolve(addresses)));
const family=(address:string)=>isIP(address)===4?'ipv4':'ipv6';
function list(subnets:Array<[string,number]>){const result=new BlockList();for(const [address,prefix]of subnets)result.addSubnet(address,prefix,family(address));return result;}
const loopbacks=list([['127.0.0.0',8],['::1',128]]);
const compatibleIpv6=list([['::',96]]);
// These destinations are never model servers, even if an operator supplies a broad subnet.
const forbidden=list([['0.0.0.0',8],['169.254.0.0',16],['224.0.0.0',4],['240.0.0.0',4],['::',128],['fe80::',10],['ff00::',8],['fd00:ec2::254',128],['100.100.100.200',32],['168.63.129.16',32],['64:ff9b::',96],['64:ff9b:1::',48],['2002::',16],['2001::',32]]);

/** Deployment-only CIDRs, resolved and checked in the socket lookup callback. No second DNS lookup. */
export function ollamaNetwork(endpoint:string,networks:unknown=[],resolve:OllamaResolver=lookupAll){
 const url=new URL(endpoint),hostname=url.hostname.replace(/^\[|\]$/g,''),literal=isIP(hostname),local=['localhost','127.0.0.1','::1'].includes(hostname);
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.pathname!=='/'||url.search||url.hash||!Array.isArray(networks)||networks.length>32)throw Error('Invalid Ollama network configuration.');
 const permitted4=new BlockList(),permitted6=new BlockList();
 for(const cidr of networks){
  if(typeof cidr!=='string'||cidr.includes('%'))throw Error('Invalid Ollama network CIDR.');
  const parts=cidr.split('/'),version=isIP(parts[0]);
  if(parts.length!==2||!version||!/^\d{1,3}$/.test(parts[1])||Number(parts[1])<1||Number(parts[1])>(version===4?32:128))throw Error('Invalid Ollama network CIDR.');
  (version===4?permitted4:permitted6).addSubnet(parts[0],Number(parts[1]),version===4?'ipv4':'ipv6');
 }
 if(!local&&!literal&&networks.length===0)throw Error('Remote Ollama DNS requires explicit OLLAMA_ALLOWED_NETWORKS_JSON CIDRs.');
 const allowed=(address:string)=>{
  if(!isIP(address)||address.includes('%')||forbidden.check(address,family(address)))return false;
  if(isIP(address)===6){const canonical=new URL('http://['+address+']').hostname.toLowerCase();if(canonical.startsWith('[::ffff:')||canonical!=='[::1]'&&compatibleIpv6.check(address,'ipv6'))return false;}
  if(local)return loopbacks.check(address,family(address));
  return networks.length?(isIP(address)===4?permitted4:permitted6).check(address,family(address)):address===hostname;
 };
 if(literal&&!allowed(hostname))throw new AiEndpointDeniedError();
 const lookup:LookupFunction=(name,options,callback)=>{
  if(name!==hostname){callback(new AiEndpointDeniedError(),'');return;}
  void resolve(name).then(addresses=>{
   if(!addresses.length||addresses.length>64||addresses.some(item=>isIP(item.address)!==item.family||!allowed(item.address))){callback(new AiEndpointDeniedError(),'');return;}
   if(options.all)callback(null,addresses);
   else{const wanted=options.family==='IPv4'?4:options.family==='IPv6'?6:options.family,selected=wanted?addresses.find(item=>item.family===wanted):addresses[0];if(!selected){callback(new AiEndpointNotSentError(),'');return;}callback(null,selected.address,selected.family);}
  },()=>callback(new AiEndpointNotSentError(),''));
 };
 return {origin:url.origin,lookup};
}
