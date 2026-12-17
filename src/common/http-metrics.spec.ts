import { EventEmitter } from 'node:events';
import type { Request,Response } from 'express';
import { HttpMetrics } from './http-metrics';
it('counts close/finish exactly once and retains no request data',()=>{
 const metrics=new HttpMetrics(),res=Object.assign(new EventEmitter(),{statusCode:500,writableFinished:true}),next=jest.fn();
 metrics.middleware({url:'/private?secret=synthetic'} as Request,res as unknown as Response,next);
 expect(metrics.snapshot().activeRequests).toBe(1);res.emit('finish');res.emit('close');
 expect(metrics.snapshot()).toMatchObject({activeRequests:0,completedRequests:1,serverErrors:1,errorRate:1});expect(JSON.stringify(metrics.snapshot())).not.toContain('private');expect(next).toHaveBeenCalledTimes(1);
});
it('tracks only authenticated principal completions and keeps socket measurement unknown until attached',()=>{
 const metrics=new HttpMetrics(),next=jest.fn();
 const res=Object.assign(new EventEmitter(),{statusCode:403,writableFinished:true});
 metrics.middleware({principal:{userId:'server-verified-id'}} as unknown as Request,res as unknown as Response,next);
 res.emit('finish');res.emit('close');
 expect(metrics.snapshot()).toMatchObject({activeConnections:null,onlineUsers:{estimate:1,scope:'api_process',windowMs:300000}});
 expect(JSON.stringify(metrics.snapshot())).not.toContain('server-verified-id');
 const unauthenticated=Object.assign(new EventEmitter(),{statusCode:401,writableFinished:true});
 metrics.middleware({headers:{authorization:'unverified'},body:{principal:{userId:'spoofed'}}} as Request,unauthenticated as unknown as Response,next);unauthenticated.emit('finish');
 expect(metrics.snapshot().onlineUsers.estimate).toBe(1);
});
