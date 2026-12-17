/** Secrets are startup-only configuration, never part of the editable/public model policy. */
export function ollamaRequestHeaders(endpoint:string,authToken:unknown=''):Record<string,string>{
 if(process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0')throw Error('Ollama TLS certificate verification must remain enabled.');
 const headers:Record<string,string>={'Content-Type':'application/json'};
 if(authToken===undefined||authToken==='')return headers;
 if(typeof authToken!=='string'||authToken.length>4096||!/^[a-zA-Z0-9._~+\/-]+=*$/.test(authToken))throw Error('Invalid Ollama bearer configuration.');
 if(new URL(endpoint).protocol!=='https:')throw Error('Ollama bearer authentication requires HTTPS.');
 headers.Authorization='Bearer '+authToken;
 return headers;
}
