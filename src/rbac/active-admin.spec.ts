import {lockActiveAdmin} from './active-admin';
it('accepts an observed active Admin inside the transaction before an operational mutation',async()=>{
 const query=jest.fn().mockResolvedValue([{id:'operator',status:'active'}]);
 await expect(lockActiveAdmin({query},'operator')).resolves.toBeUndefined();
 expect(query.mock.calls[0][1]).toEqual(['operator',null]);
});
it.each([{rows:[]},{rows:[{id:'operator',status:'locked'}]},{rows:[{id:'operator',status:'disabled'}]}])('denies absent, non-Admin or inactive operator observations %#',async ({rows})=>{
 await expect(lockActiveAdmin({query:jest.fn().mockResolvedValue(rows)},'operator')).rejects.toMatchObject({status:403});
});
it('fails closed when the SQL transaction or account lock cannot be verified',async()=>{
 await expect(lockActiveAdmin({query:jest.fn().mockRejectedValue(Error('TRANSACTION_OR_SQL_UNAVAILABLE'))},'operator')).rejects.toThrow('TRANSACTION_OR_SQL_UNAVAILABLE');
});
