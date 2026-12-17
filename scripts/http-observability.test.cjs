require('./project-storage.cjs')();require('ts-node/register/transpile-only');
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),{EventEmitter}=require('node:events');
const {OnlineUserActivity}=require('../src/common/online-user-activity'),{HttpMetrics}=require('../src/common/http-metrics');
test('online estimate counts distinct recent activity, expires and exposes no account identifiers',()=>{
 let now=0;const activity=new OnlineUserActivity(()=>now,1000,2);
 activity.observe('synthetic-private-user');activity.observe('synthetic-private-user');assert.equal(activity.snapshot().estimate,1);
 now=500;activity.observe('second-user');now=1000;assert.equal(activity.snapshot().estimate,1);
 now=1500;assert.equal(activity.snapshot().estimate,0);
 assert.equal(JSON.stringify(activity).includes('synthetic-private-user'),false);
 assert.equal(JSON.stringify(activity.snapshot()).includes('second-user'),false);
});
test('bounded activity cardinality never presents a truncated count as a complete estimate',()=>{
 let now=0;const activity=new OnlineUserActivity(()=>now,1000,1);
 activity.observe('first');activity.observe('overflow');assert.equal(activity.snapshot().estimate,null);assert.equal(activity.snapshot().trackedLowerBound,1);assert.equal(activity.snapshot().saturated,true);
 now=1000;assert.equal(activity.snapshot().estimate,0);assert.equal(activity.snapshot().saturated,false);
});
test('unattached sockets remain unknown; only server-authenticated request metadata contributes activity',()=>{
 const metrics=new HttpMetrics(),response=()=>Object.assign(new EventEmitter(),{statusCode:200,writableFinished:true});
 assert.equal(metrics.snapshot().activeConnections,null);
 const untrusted=response();metrics.middleware({headers:{authorization:'private-token'},body:{principal:{userId:'spoofed'}}},untrusted,()=>{});untrusted.emit('finish');assert.equal(metrics.snapshot().onlineUsers.estimate,0);
 const verified=response();metrics.middleware({principal:{userId:'server-verified-id'}},verified,()=>{});verified.emit('finish');verified.emit('close');
 assert.equal(metrics.snapshot().onlineUsers.estimate,1);assert.equal(metrics.snapshot().completedRequests,2);
 const serialized=JSON.stringify(metrics.snapshot());for(const secret of ['server-verified-id','spoofed','private-token'])assert.equal(serialized.includes(secret),false);
});
test('native TCP keep-alive connection count is distinct from completed requests and closes accurately',{timeout:5000},async()=>{
 const metrics=new HttpMetrics(),server=http.createServer((req,res)=>{metrics.middleware(req,res,()=>{});req.principal={userId:'fixture-authenticated-id'};res.end('synthetic');});
 metrics.attachServer(server);metrics.attachServer(server);
 let socketClosed;server.once('connection',socket=>{socketClosed=new Promise(resolve=>socket.once('close',resolve));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const agent=new http.Agent({keepAlive:true,maxSockets:1});
 const request=()=>new Promise((resolve,reject)=>{http.get({hostname:'127.0.0.1',port:server.address().port,agent},res=>{res.resume();res.on('end',resolve);}).on('error',reject);});
 try{await request();await request();assert.equal((await metrics.snapshotWithConnections()).activeConnections,1);assert.equal(metrics.snapshot().activeRequests,0);assert.equal(metrics.snapshot().completedRequests,2);assert.equal(metrics.snapshot().onlineUsers.estimate,1);
  const attachedLate=new HttpMetrics();attachedLate.attachServer(server);assert.equal((await attachedLate.snapshotWithConnections()).activeConnections,1,'Direct getConnections accounts for existing sockets after late attachment');
 }finally{agent.destroy();await new Promise(resolve=>server.close(resolve));}
 await socketClosed;assert.equal((await metrics.snapshotWithConnections()).activeConnections,0);
});
test('connection source failure, timeout or multiple-server ambiguity stays unknown',async()=>{
 for(const getConnections of [callback=>callback(Error('private'),1),callback=>callback(null,-1),()=>{throw Error('private');},()=>{}]){
  const metrics=new HttpMetrics();metrics.attachServer({getConnections});assert.equal((await metrics.snapshotWithConnections()).activeConnections,null);
 }
 const metrics=new HttpMetrics();metrics.attachServer({getConnections:callback=>callback(null,1)});metrics.attachServer({getConnections:callback=>callback(null,2)});
 assert.equal((await metrics.snapshotWithConnections()).activeConnections,null);
 let complete;const delayed=new HttpMetrics();delayed.attachServer({getConnections:callback=>{complete=callback;}});const pending=delayed.snapshotWithConnections();delayed.attachServer({getConnections:callback=>callback(null,2)});complete(null,1);assert.equal((await pending).activeConnections,null);
});
test('native upgraded socket remains measurable after listener shutdown and late attachment',{timeout:5000},async()=>{
 const server=http.createServer();let accepted;
 server.on('upgrade',(_req,socket)=>{accepted=socket;socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: synthetic\r\n\r\n');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const client=await new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port:server.address().port,headers:{Connection:'Upgrade',Upgrade:'synthetic'}});req.on('upgrade',(_res,socket)=>resolve(socket));req.on('error',reject);req.end();});
 const closed=new Promise(resolve=>server.close(resolve));
 try{assert.equal(server.listening,false);const late=new HttpMetrics();late.attachServer(server);assert.equal((await late.snapshotWithConnections()).activeConnections,1);
 }finally{client.destroy();accepted.destroy();await closed;}
});
