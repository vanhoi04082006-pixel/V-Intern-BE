import { AiGenerationService } from './ai-generation.service';
function fixture(){
 const service=Object.create(AiGenerationService.prototype),workers={observe:jest.fn(),canPoll:jest.fn().mockResolvedValue(false)},query=jest.fn().mockResolvedValue([]),findOne=jest.fn();
 Object.assign(service,{planningActive:new Map(),planningStopping:false,planningScanning:false,planningConcurrency:1,workers,dataSource:{query},batches:{findOne}});
 return {service,workers,query,findOne};
}
describe('Planning worker graceful lifecycle and pause boundary',()=>{
 it('does not enumerate job content or call AI for an explicit process request while paused',async()=>{
  const f=fixture();await f.service.processPlanningJob('plan');expect(f.findOne).not.toHaveBeenCalled();expect(f.query).not.toHaveBeenCalled();expect(f.workers.observe).toHaveBeenLastCalledWith('planning',0,false);
 });
 it('keeps expired-lease maintenance available while queue admissions are paused',async()=>{
  const f=fixture();await f.service.scanPlanning();expect(f.query).toHaveBeenCalledTimes(1);expect(f.query.mock.calls[0][0]).toContain('generationLeaseUntil<=SYSUTCDATETIME()');expect(f.findOne).not.toHaveBeenCalled();
  await f.service.onModuleDestroy();await f.service.scanPlanning();expect(f.query).toHaveBeenCalledTimes(1);
 });
 it('drains admitted work at shutdown, refuses another local claim and stops new scans',async()=>{
  const f=fixture();f.workers.canPoll.mockResolvedValue(true);let release!:(value:null)=>void;
  f.findOne.mockImplementation(()=>new Promise(resolve=>{release=resolve;}));const pending=f.service.processPlanningJob('plan');
  await new Promise(resolve=>setImmediate(resolve));expect(f.findOne).toHaveBeenCalledTimes(1);
  await f.service.processPlanningJob('another-plan');expect(f.findOne).toHaveBeenCalledTimes(1);
  let stopped=false;const stopping=f.service.onModuleDestroy().then(()=>{stopped=true;});
  await new Promise(resolve=>setImmediate(resolve));expect(stopped).toBe(false);release(null);await Promise.all([pending,stopping]);
  await f.service.processPlanningJob('new-plan');await f.service.scanPlanning();expect(f.findOne).toHaveBeenCalledTimes(1);expect(f.query).not.toHaveBeenCalled();expect(f.workers.observe).toHaveBeenLastCalledWith('planning',0,true);
 });
});
