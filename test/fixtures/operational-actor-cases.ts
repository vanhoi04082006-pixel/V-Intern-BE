import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DataSource} from 'typeorm';
import {ensureRbac} from '../../src/bootstrap/ensure-rbac';
import {lockActiveAdmin} from '../../src/rbac/active-admin';
import {PermissionsService} from '../../src/rbac/permissions.service';
import {UserRole} from '../../src/rbac/entities/user-role.entity';
import {GroupMember} from '../../src/groups/entities/group-member.entity';
import {GroupRole} from '../../src/groups/entities/group-role.entity';
import {Role} from '../../src/rbac/entities/role.entity';
import {RolePermission} from '../../src/rbac/entities/role-permission.entity';
import {Permission} from '../../src/rbac/entities/permission.entity';
export const OPERATIONAL_ACTOR_CASE_NAMES=[
 'accepts direct and group-inherited Admins, refusing active non-Admins and absent actors',
 'refuses a locked Admin while preserving their role and refuses use outside a transaction',
 'holds the actor lock until commit so a simultaneous account lock cannot cross a command mutation',
 'holds the effective group grants and required permission until commit, then observes membership revocation',
 'reads the same effective permissions and role scope using a real pool limited to one connection',
] as const;
export const OPERATIONAL_ACTOR_ENTITIES=[UserRole,GroupMember,GroupRole,Role,RolePermission,Permission];
const forbidden=(error:unknown)=>Boolean(error&&typeof error==='object'&&'status' in error&&error.status===403);
const lockTimeout=(error:unknown)=>{
 assert.ok(error&&typeof error==='object'&&'driverError' in error);const driver=error.driverError;
 assert.ok(driver&&typeof driver==='object'&&'number' in driver);assert.equal(driver.number,1222);return true;
};
/** Identical SQL assertions shared by Jest and the low-memory native runner. CI keeps all five cases. */
export async function operationalActorCases(db:DataSource){
 if(db.options.type!=='mssql'||db.options.host!=='127.0.0.1'||!/^VIntern_E2E_CI_\d+_\d+$/.test(db.options.database??''))throw Error('Owned loopback CI database required for synthetic authority cases');
 await ensureRbac(db);
 const [admin,member,ordinary,group]=[randomUUID(),randomUUID(),randomUUID(),randomUUID()];
 for(const id of [admin,member,ordinary])await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,'Operational authority fixture','not-a-login','active')",[id,id+'@fixture.invalid']);
 await db.query("INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code='admin'",[admin]);
 await db.query("INSERT INTO user_groups(id,code,name) VALUES(@0,@0,'Inherited Admin fixture')",[group]);
 await db.query('INSERT INTO group_members(groupId,userId) VALUES(@0,@1)',[group,member]);
 await db.query("INSERT INTO group_roles(groupId,roleId) SELECT @0,id FROM roles WHERE code='admin'",[group]);
 const runs:Array<()=>Promise<void>>=[
  async()=>{
   for(const id of [admin,member])assert.equal(await db.transaction(em=>lockActiveAdmin(em,id)),undefined);
   for(const id of [ordinary,randomUUID()])await assert.rejects(db.transaction(em=>lockActiveAdmin(em,id)),forbidden);
  },
  async()=>{
   await db.query("UPDATE users SET status='locked' WHERE id=@0",[member]);
   await assert.rejects(db.transaction(em=>lockActiveAdmin(em,member)),forbidden);
   assert.equal((await db.query("SELECT COUNT(*) n FROM group_members gm JOIN group_roles gr ON gr.groupId=gm.groupId JOIN roles r ON r.id=gr.roleId WHERE gm.userId=@0 AND r.code='admin'",[member]))[0].n,1);
   await assert.rejects(lockActiveAdmin(db.manager,admin),/must be transactional/);
  },
  async()=>{
   const writer=db.createQueryRunner();await writer.connect();
   try{
    await db.transaction(async em=>{
     await lockActiveAdmin(em,admin);
     await assert.rejects(writer.query("SET LOCK_TIMEOUT 0; UPDATE users SET status='locked' WHERE id=@0",[admin]),lockTimeout);
     assert.equal((await em.query('SELECT status FROM users WHERE id=@0',[admin]))[0].status,'active');
    });
    await writer.query("SET LOCK_TIMEOUT 5000; UPDATE users SET status='locked' WHERE id=@0",[admin]);
    assert.equal((await db.query('SELECT status FROM users WHERE id=@0',[admin]))[0].status,'locked');
   }finally{try{await writer.query('SET LOCK_TIMEOUT -1');}finally{await writer.release();}}
  },
  async()=>{
   await db.query("UPDATE users SET status='active' WHERE id=@0",[member]);
   const writer=db.createQueryRunner();await writer.connect();
   try{
    await db.transaction(async em=>{
     await lockActiveAdmin(em,member,'settings.update');
     await assert.rejects(writer.query('SET LOCK_TIMEOUT 0; DELETE FROM group_members WHERE groupId=@0 AND userId=@1',[group,member]),lockTimeout);
     await assert.rejects(writer.query('SET LOCK_TIMEOUT 0; DELETE FROM group_roles WHERE groupId=@0',[group]),lockTimeout);
     await assert.rejects(writer.query("SET LOCK_TIMEOUT 0; DELETE rp FROM role_permissions rp JOIN permissions p ON p.id=rp.permissionId JOIN roles r ON r.id=rp.roleId WHERE p.code='settings.update' AND r.code='admin'"),lockTimeout);
    });
    await writer.query('SET LOCK_TIMEOUT 5000; DELETE FROM group_members WHERE groupId=@0 AND userId=@1',[group,member]);
    await assert.rejects(db.transaction(em=>lockActiveAdmin(em,member,'settings.update')),forbidden);
   }finally{try{await writer.query('SET LOCK_TIMEOUT -1');await writer.query('IF NOT EXISTS(SELECT 1 FROM group_members WHERE groupId=@0 AND userId=@1) INSERT INTO group_members(groupId,userId) VALUES(@0,@1)',[group,member]);}finally{await writer.release();}}
  },
  async()=>{
   if(db.options.type!=='mssql')throw Error('SQL Server fixture required');
   const single=new DataSource({...db.options,pool:{...db.options.pool,max:1,min:0,acquireTimeoutMillis:1000}});await single.initialize();
   try{
    const permissions=new PermissionsService(single.getRepository(UserRole),single.getRepository(GroupMember),single.getRepository(GroupRole),single.getRepository(Role),single.getRepository(RolePermission),single.getRepository(Permission));
    await single.transaction(async em=>{
     await lockActiveAdmin(em,member,'settings.update');const snapshot=await permissions.accessSnapshot(member,em);
     assert.equal(snapshot.roles.has('admin'),true);assert.equal(snapshot.permissions.has('settings.update'),true);
     assert.equal(await permissions.hasRole(member,'admin',em),true);assert.equal(await permissions.hasRole(member,'candidate',em),false);
    });
   }finally{await single.destroy();}
  },
 ];
 assert.equal(runs.length,OPERATIONAL_ACTOR_CASE_NAMES.length);
 return runs.map((run,index)=>({name:OPERATIONAL_ACTOR_CASE_NAMES[index],run}));
}
