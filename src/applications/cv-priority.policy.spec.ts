import { cvPriorityCommand } from './cv-priority.policy';
const requestId='00000000-0000-4000-8000-000000000001',version='0x0000000000000001';
it('binds a bounded priority intent to a positive current CV revision and full rowversion',()=>{
 expect(cvPriorityCommand({requestId,version,revision:3,priority:-10})).toEqual({requestId,version,revision:3,priority:-10});
 expect(cvPriorityCommand({requestId,version,revision:3,priority:10})).toHaveProperty('priority',10);
 for(const patch of [{revision:0},{revision:'3'},{priority:11},{priority:-11},{priority:0.5},{priority:'1'},{version:'0x01'},{requestId:'invalid'},{status:'booked'}])expect(()=>cvPriorityCommand({requestId,version,revision:3,priority:0,...patch})).toThrow();
});
