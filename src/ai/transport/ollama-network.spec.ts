import {ollamaNetwork} from './ollama-network';
import type {LookupAddress} from 'node:dns';
async function resolve(endpoint:string,addresses:LookupAddress[],networks:string[]=[]){
 const boundary=ollamaNetwork(endpoint,networks,async()=>addresses);
 return new Promise((yes,no)=>boundary.lookup(new URL(endpoint).hostname.replace(/^\[|\]$/g,''),{all:true},(error,value)=>error?no(error):yes(value)));
}
it('pins localhost DNS to loopback and refuses any mixed or rebound answer',async()=>{
 await expect(resolve('http://localhost:11434',[{address:'127.0.0.1',family:4},{address:'::1',family:6}])).resolves.toHaveLength(2);
 for(const address of ['10.0.0.2','8.8.8.8','169.254.169.254'])await expect(resolve('http://localhost:11434',[{address:'127.0.0.1',family:4},{address,family:4}])).rejects.toThrow('boundary');
});
it('requires startup-only networks for a remote DNS name and checks every IPv4/IPv6 answer',async()=>{
 expect(()=>ollamaNetwork('https://models.example')).toThrow('OLLAMA_ALLOWED_NETWORKS_JSON');
 await expect(resolve('https://models.example',[{address:'10.2.3.4',family:4}],['10.2.3.0/24'])).resolves.toHaveLength(1);
 await expect(resolve('https://models.example',[{address:'fd42::7',family:6}],['fd42::/64'])).resolves.toHaveLength(1);
 await expect(resolve('https://models.example',[{address:'10.2.3.4',family:4},{address:'10.3.0.1',family:4}],['10.2.3.0/24'])).rejects.toThrow('boundary');
});
it.each(['169.254.169.254','100.100.100.200','168.63.129.16','224.0.0.1','0.0.0.0','[fe80::1]','[fd00:ec2::254]','[::ffff:169.254.169.254]','[64:ff9b::a9fe:a9fe]','[2002:a9fe:a9fe::1]'])('refuses metadata/link-local/special literal %s despite an exact allowlist',host=>{
 const address=host.replace(/^\[|\]$/g,'');expect(()=>ollamaNetwork('https://'+host,[address+'/'+(host.includes(':')?128:32)])).toThrow('boundary');
});
it('accepts an explicitly configured remote literal without DNS and refuses a contradictory subnet',()=>{
 expect(()=>ollamaNetwork('https://10.2.3.4')).not.toThrow();expect(()=>ollamaNetwork('https://10.2.3.4',['10.9.0.0/16'])).toThrow('boundary');
});
it.each([['0.0.0.0/0'],['::/0'],['10.0.0.0/33'],['10.0.0.0'],['fe80::1%eth0/64'],['invalid'],Array(33).fill('10.0.0.0/8')].map(networks=>[networks]))('refuses malformed or overbroad network list %j',networks=>{
 expect(()=>ollamaNetwork('https://models.example',networks)).toThrow();
});
it('does not accept resolver family lies or an empty address set',async()=>{
 await expect(resolve('http://localhost:11434',[{address:'127.0.0.1',family:6}])).rejects.toThrow('boundary');await expect(resolve('http://localhost:11434',[])).rejects.toThrow('boundary');
});
