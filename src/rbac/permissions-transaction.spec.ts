import {PermissionsService} from './permissions.service';
function fixture(){
 const globalQuery=jest.fn(async()=>{throw Error('SECOND_POOL_CONNECTION_FORBIDDEN');});
 const repository={query:globalQuery,find:globalQuery};
 const dependencies=Array.from({length:6},()=>repository) as unknown as ConstructorParameters<typeof PermissionsService>;
 const manager={query:jest.fn().mockResolvedValue([{roleCode:'admin',permissionCode:'settings.update'},{roleCode:'instructor',permissionCode:null}])};
 return {permissions:new PermissionsService(...dependencies),manager,globalQuery};
}
it('reads effective authorization through the supplied transaction without acquiring another pooled connection',async()=>{
 const f=fixture(),snapshot=await f.permissions.accessSnapshot('operator',f.manager);
 expect([...snapshot.roles]).toEqual(['admin','instructor']);expect([...snapshot.permissions]).toEqual(['settings.update']);expect(f.globalQuery).not.toHaveBeenCalled();
});
it('uses the same transaction for role predicates, preserving grant and denial semantics',async()=>{
 const f=fixture();expect(await f.permissions.hasRole('operator','admin',f.manager)).toBe(true);expect(await f.permissions.hasRole('operator','student',f.manager)).toBe(false);expect(f.globalQuery).not.toHaveBeenCalled();
});
it('does not fall back to the global pool after a transactional authorization read fails',async()=>{
 const f=fixture();f.manager.query.mockRejectedValue(Error('TRANSACTION_READ_FAILED'));
 await expect(f.permissions.accessSnapshot('operator',f.manager)).rejects.toThrow('TRANSACTION_READ_FAILED');expect(f.globalQuery).not.toHaveBeenCalled();
});
