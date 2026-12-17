import {ForbiddenException} from '@nestjs/common';
import type {EntityManager} from 'typeorm';
/** Server-only operational fence. Call at the start of the mutation transaction; existing domain/permission guards still apply. */
export async function lockActiveAdmin(em:Pick<EntityManager,'query'>,actor:string,permission?:'applications.manage'|'settings.update'|'settings.read'){
 const [account]=await em.query(`IF @@TRANCOUNT=0 THROW 51000,'Operational actor checks must be transactional',1;
  DECLARE @active bit=0;
  SELECT @active=1 FROM users WITH(UPDLOCK,HOLDLOCK) WHERE id=@0 AND status='active';
  ;WITH effective AS (
   SELECT ur.roleId FROM user_roles ur WITH(HOLDLOCK) WHERE ur.userId=@0
   UNION SELECT gr.roleId FROM group_members gm WITH(HOLDLOCK) JOIN group_roles gr WITH(HOLDLOCK) ON gr.groupId=gm.groupId WHERE gm.userId=@0
  )
  SELECT u.id,u.status FROM users u WITH(UPDLOCK,HOLDLOCK) WHERE @active=1 AND u.id=@0 AND u.status='active'
   AND EXISTS(SELECT 1 FROM roles r WITH(HOLDLOCK) JOIN effective e ON e.roleId=r.id WHERE r.code='admin')
   AND (@1 IS NULL OR EXISTS(SELECT 1 FROM permissions p WITH(HOLDLOCK) JOIN role_permissions rp WITH(HOLDLOCK) ON rp.permissionId=p.id
    JOIN effective e ON e.roleId=rp.roleId WHERE p.code=@1))`,[actor,permission??null]);
 if(account?.status!=='active')throw new ForbiddenException('An active Admin account and current Admin role are required for this operational command.');
}
