import { EventEmitter } from 'node:events';
import type { Request,Response } from 'express';
import { requestAdmission } from './request-admission';
const response=()=>Object.assign(new EventEmitter(),{statusCode:200,setHeader:jest.fn(),end:jest.fn()});
it('rejects an excessive upload before body parsing while retaining capacity for login',()=>{
 const gate=requestAdmission({API_MAX_IN_FLIGHT:'2',API_MAX_CONCURRENT_UPLOADS:'1'}),next=jest.fn(),first=response(),second=response(),login=response();
 gate({method:'POST',originalUrl:'/api/v1/applications'} as Request,first as unknown as Response,next);
 gate({method:'POST',originalUrl:'/api/v1/applications/me/cv'} as Request,second as unknown as Response,next);
 expect(second.statusCode).toBe(503);expect(next).toHaveBeenCalledTimes(1);expect(second.setHeader).toHaveBeenCalledWith('Retry-After','5');
 gate({method:'POST',originalUrl:'/api/v1/auth/login'} as Request,login as unknown as Response,next);expect(next).toHaveBeenCalledTimes(2);
 first.emit('finish');first.emit('close');login.emit('close');const later=response();gate({method:'POST',originalUrl:'/api/v1/applications'} as Request,later as unknown as Response,next);expect(next).toHaveBeenCalledTimes(3);
});
