import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { ApplicationWorkflow } from './application-workflow.service';
import { OllamaAvailability } from '../ai/providers/ollama-availability';
import { ApplicationsService } from './applications.service';
import { IntakeAgents } from './intake-agents.service';
import { InterviewBookingsService } from './interview-bookings.service';
import { CvScreeningService } from './cv-screening.service';
import { DomainWorkers } from '../operations/domain-workers.service';
const workerControls = () => ({register:jest.fn(),observe:jest.fn(),canPoll:jest.fn().mockResolvedValue(true),beforeClaim:jest.fn().mockResolvedValue(true)}) as unknown as DomainWorkers;
describe('CV processing when local AI is unavailable',()=>{
 afterEach(()=>jest.restoreAllMocks());
 const app={id:'synthetic-app',roundId:'synthetic-round',priorWorkerAttempts:0,priorLeaseToken:null};
 function fixture(policy:unknown){
  const query=jest.fn().mockImplementation((sql:string)=>sql.startsWith(';WITH due')?Promise.resolve([app]):sql.startsWith('SELECT ownerId')?Promise.resolve([{ownerId:'synthetic-owner'}]):Promise.resolve([]));
  const facts=jest.fn(),latest=jest.fn().mockResolvedValue(policy);
  const workflow=new ApplicationWorkflow({query,transaction:(fn:(em:unknown)=>unknown)=>fn({query})} as unknown as DataSource,new ConfigService({AI_PROVIDER:'ollama'}),{} as ApplicationsService,{facts} as unknown as IntakeAgents,{} as InterviewBookingsService,{latest} as unknown as CvScreeningService,workerControls());
  return {query,facts,latest,workflow};
 }
 it('marks waiting before leasing or spending attempts when the text workload is offline',async()=>{
  const available=jest.spyOn(OllamaAvailability.prototype,'available').mockResolvedValue(false),f=fixture(null);
  expect(await f.workflow.tick()).toBe(0);expect(f.query).toHaveBeenCalledTimes(1);expect(f.query.mock.calls[0][0]).toContain("lastCode='WAITING_FOR_AI'");expect(f.query.mock.calls[0][0]).not.toContain('workerAttempts=');expect(f.facts).not.toHaveBeenCalled();expect(available).toHaveBeenCalledWith(false,expect.arrayContaining(['cv-analyst']));
 });
 it('restores attempt count and releases lease when only required PDF capability is unavailable',async()=>{
  jest.spyOn(OllamaAvailability.prototype,'available').mockResolvedValueOnce(true).mockResolvedValueOnce(false);const f=fixture({id:'synthetic-policy'});
  expect(await f.workflow.tick()).toBe(1);const deferred=f.query.mock.calls.find(([sql])=>sql.includes("status='queued',lastCode='WAITING_FOR_AI'"));expect(deferred?.[0]).toContain('workerAttempts=@2');expect(deferred?.[1][2]).toBe(0);expect(f.facts).not.toHaveBeenCalled();
 });
 it('does not require PDF support for a round without a visual screening policy',async()=>{
  const available=jest.spyOn(OllamaAvailability.prototype,'available').mockResolvedValue(true),f=fixture(null);
  await f.workflow.tick();expect(available).toHaveBeenCalledTimes(1);expect(available.mock.calls[0][0]).toBe(false);expect(f.query.mock.calls.some(([sql])=>sql.includes("status='queued',lastCode='WAITING_FOR_AI'"))).toBe(false);
 });
 it('admits only configured concurrent CV workers and leaves excess ticks unclaimed',async()=>{
  jest.spyOn(OllamaAvailability.prototype,'available').mockResolvedValue(true);const releases:Array<()=>void>=[];
  const query=jest.fn().mockImplementation(()=>new Promise<unknown[]>(resolve=>releases.push(()=>resolve([]))));
  const workflow=new ApplicationWorkflow({query,transaction:(fn:(em:unknown)=>unknown)=>fn({query})} as unknown as DataSource,new ConfigService({AI_PROVIDER:'ollama',APPLICATION_WORKER_CONCURRENCY:2}),{} as ApplicationsService,{} as IntakeAgents,{} as InterviewBookingsService,undefined,workerControls());
  const first=workflow.tick(),second=workflow.tick();await new Promise<void>(resolve=>setImmediate(resolve));
  try{expect(await workflow.tick()).toBe(0);expect(query).toHaveBeenCalledTimes(2);}finally{releases.forEach(release=>release());await Promise.all([first,second]);}
 });
 it('fails closed before CV mutation when the SQL operational gate cannot be read',async()=>{
  const query=jest.fn(),workers=workerControls();jest.spyOn(workers,'canPoll').mockRejectedValue(Error('Synthetic SQL outage'));
  const workflow=new ApplicationWorkflow({query} as unknown as DataSource,new ConfigService({AI_PROVIDER:'mock'}),{} as ApplicationsService,{} as IntakeAgents,{} as InterviewBookingsService,undefined,workers);
  await expect(workflow.tick()).rejects.toThrow('Synthetic SQL outage');expect(query).not.toHaveBeenCalled();expect(workers.observe).toHaveBeenLastCalledWith('cv',0,false);
 });
});
