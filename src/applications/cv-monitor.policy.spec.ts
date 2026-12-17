import { cvMonitorFilters,cvMonitorAction } from './cv-monitor.policy';

describe('CV monitor contracts',()=>{
 it('defaults to bounded real backend pagination and escapes literal search wildcards',()=>{
  expect(cvMonitorFilters({})).toMatchObject({page:1,pageSize:25,search:null,status:null,roundId:null});
  expect(cvMonitorFilters({page:'3',pageSize:'50',search:'  An_50%[x]  ',status:'waiting_for_ai'})).toMatchObject({page:3,pageSize:50,search:'An_50%[x]',like:'%An!_50!%![x]%',status:'waiting_for_ai'});
 });
 it.each([{page:'0'},{pageSize:'500'},{page:['1']},{status:'passed'},{roundId:'bad'},{search:'x'.repeat(161)},{sort:'email;DROP TABLE users'},{from:'yesterday'}])('rejects unsafe/unbounded filters %j',raw=>{
  expect(()=>cvMonitorFilters(raw)).toThrow();
 });
 it('requires a command UUID and exact row version, and never accepts arbitrary target state',()=>{
  const id='00000000-0000-4000-8000-000000000001';
  expect(cvMonitorAction({requestId:id,version:'0x0000000000000123'},'retry')).toEqual({requestId:id,version:'0x0000000000000123',action:'retry'});
  expect(()=>cvMonitorAction({requestId:id,version:'0x123'},'cancel')).toThrow();
  expect(()=>cvMonitorAction({requestId:id,version:'0x0000000000000123',status:'booked'},'retry')).toThrow();
 });
});
