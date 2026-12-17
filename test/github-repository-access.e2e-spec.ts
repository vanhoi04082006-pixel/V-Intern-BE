import "dotenv/config";
import { randomBytes, randomUUID } from "crypto";
import { ConfigService } from "@nestjs/config";
import { hash } from "bcryptjs";
import { DataSource } from "typeorm";
import source from "../src/database/data-source";
import { ensureRbac } from "../src/bootstrap/ensure-rbac";
import { User } from "../src/users/entities/user.entity";
import { UserRole } from "../src/rbac/entities/user-role.entity";
import { Role } from "../src/rbac/entities/role.entity";
import { RolePermission } from "../src/rbac/entities/role-permission.entity";
import { Permission } from "../src/rbac/entities/permission.entity";
import { GroupMember } from "../src/groups/entities/group-member.entity";
import { GroupRole } from "../src/groups/entities/group-role.entity";
import { PermissionsService } from "../src/rbac/permissions.service";
import { InternshipSession } from "../src/sessions/entities/internship-session.entity";
import { SessionMember } from "../src/sessions/entities/session-member.entity";
import { GithubAuthService } from "../src/github/github-auth.service";
import { GithubClient } from "../src/github/github-client";
import { GithubApiError } from '../src/github/github-client';
import { GithubRepositoryAccountService } from '../src/github/github-repository-account.service';
import { GithubRepositoriesService } from '../src/github/github-repositories.service';
import { GithubInvitationsService } from '../src/github/github-invitations.service';
import { CommunicationsService } from '../src/communications/communications.service';
import { GithubWebhookService } from '../src/github/github-webhook.service';
import { sealToken } from '../src/github/github-security';
import { beginRepositoryCreation } from '../src/github/repository-creation-state';

// Real SQL tests. Only the external OAuth exchange/identity HTTP transport is mocked.
describe("GitHub OAuth and repository access on the current SQL schema", () => {
  let db: DataSource, permissions: PermissionsService;
  let owner: User, reader: User, student: User, admin: User, sessionId: string;
  const centralKey = randomBytes(32).toString('base64');
  const centralConfig = new ConfigService({ GITHUB_CLIENT_ID: 'fixture-client', GITHUB_CLIENT_SECRET: 'fixture-secret', GITHUB_CALLBACK_URL: 'http://localhost:8080/api/v1/github/callback', FRONTEND_ORIGIN: 'http://localhost:3001', GITHUB_TOKEN_ENCRYPTION_KEY: centralKey });
  const centralIdentity = { id: Math.floor(Math.random() * 1000000000) + 2000000000, login: 'platform-owner' };
  const centralClient = { call: jest.fn(async () => centralIdentity) };
  let centralAuth: GithubAuthService, centralAccount: GithubRepositoryAccountService;
  let priorRepositoryAccount: { userId: string; githubUserId: string | number; configuredBy: string; updatedAt: Date } | undefined;
  let capturedRepositoryAccount = false;
  const originalFetch = global.fetch;
  beforeAll(async () => {
    const database = process.env.E2E_DB_NAME ?? "";
    if (
      !/^[A-Za-z0-9_]+$/.test(database) ||
      !/(?:^|_)(?:E2E|Test)(?:_|$)/i.test(database)
    )
      throw new Error("Explicit disposable E2E database required.");
    const options = source.options;
    if (options.type !== "mssql")
      throw new Error("SQL Server datasource required.");
    db = new DataSource({ ...options, database, synchronize: false });
    await db.initialize();
    await db.runMigrations({ transaction: "all" });
    expect(await db.showMigrations()).toBe(false);
    [priorRepositoryAccount] = await db.query('SELECT * FROM github_repository_account WHERE id=1');
    capturedRepositoryAccount = true;
    await ensureRbac(db);
    permissions = new PermissionsService(
      db.getRepository(UserRole),
      db.getRepository(GroupMember),
      db.getRepository(GroupRole),
      db.getRepository(Role),
      db.getRepository(RolePermission),
      db.getRepository(Permission),
    );
    async function user(roleCode: string) {
      const suffix = randomUUID().slice(0, 8),
        role = await db.getRepository(Role).findOneByOrFail({ code: roleCode });
      const record = await db
        .getRepository(User)
        .save({
          email: `github.${suffix}@vintern.test`,
          username: `github.${suffix}`,
          displayName: `GitHub ${suffix}`,
          passwordHash: await hash(randomBytes(16).toString("hex"), 10),
          status: "active",
        });
      await db
        .getRepository(UserRole)
        .insert({ userId: record.id, roleId: role.id });
      return record;
    }
    owner = await user("instructor");
    reader = await user("instructor");
    student = await user("intern");
    admin = await user('admin');
    centralAuth = new GithubAuthService(db, centralConfig, centralClient as unknown as GithubClient, permissions);
    centralAccount = new GithubRepositoryAccountService(db, centralAuth, centralClient as unknown as GithubClient, permissions);
    const session = await db
      .getRepository(InternshipSession)
      .save({
        code: `GITHUB-${randomUUID().slice(0, 8)}`,
        name: "GitHub repository SQL regression",
        leadInstructorId: owner.id,
        status: "upcoming",
        startDate: new Date(),
        endDate: new Date(Date.now() + 86400000),
      });
    sessionId = session.id;
    await db
      .getRepository(SessionMember)
      .insert({ sessionId, userId: student.id });
  }, 60000);
  afterEach(() => {
    global.fetch = originalFetch;
  });
  afterAll(async () => {
    if (db?.isInitialized) {
      try {
        if (capturedRepositoryAccount) {
          await db.transaction(async em => {
            await em.query('DELETE FROM github_repository_account WHERE id=1');
            if (priorRepositoryAccount) await em.query('INSERT INTO github_repository_account(id,userId,githubUserId,configuredBy,updatedAt) VALUES(1,@0,@1,@2,CONVERT(datetime2,@3,127))', [priorRepositoryAccount.userId, priorRepositoryAccount.githubUserId, priorRepositoryAccount.configuredBy, priorRepositoryAccount.updatedAt.toISOString()]);
          });
          expect(await db.query('SELECT * FROM github_repository_account WHERE id=1')).toEqual(priorRepositoryAccount ? [priorRepositoryAccount] : []);
        }
      } finally { await db.destroy(); }
    }
  });

  it("consumes OAuth state once, stores an encrypted token and binds the active application user", async () => {
    const config = new ConfigService({
      GITHUB_CLIENT_ID: "fixture-client",
      GITHUB_CLIENT_SECRET: "fixture-server-secret",
      GITHUB_CALLBACK_URL: "http://localhost:8080/api/v1/github/callback",
      FRONTEND_ORIGIN: "http://localhost:3001",
      GITHUB_TOKEN_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    });
    const identity = {
      id: Math.floor(Math.random() * 1000000000) + 1000000000,
      login: "fixture-instructor",
    };
    const client = { call: jest.fn(async () => identity) };
    const oauth = new GithubAuthService(
      db,
      config,
      client as unknown as GithubClient,
      permissions,
    );
    const begin = await oauth.begin(owner.id);
    expect(
      new URL(begin.authorizeUrl).searchParams.get("code_challenge_method"),
    ).toBe("S256");
    global.fetch = jest.fn(
      async () =>
        new Response(
          JSON.stringify({
            access_token: "fixture-oauth-access-token",
            scope: "read:user public_repo",
          }),
          { status: 200 },
        ),
    ) as typeof fetch;
    await expect(
      oauth.finish("fixture-code", begin.state, "wrong-cookie"),
    ).rejects.toMatchObject({ status: 401 });
    expect(
      await oauth.finish("fixture-code", begin.state, begin.state),
    ).toContain("/instructor/github?connected=1");
    expect((await oauth.connection(owner.id))?.tokenCiphertext).not.toContain(
      "fixture-oauth-access-token",
    );
    expect((await oauth.token(owner.id)).token).toBe(
      "fixture-oauth-access-token",
    );
    await expect(
      oauth.finish("fixture-code", begin.state, begin.state),
    ).rejects.toMatchObject({ status: 401 });
    const locked = await oauth.begin(reader.id);
    await db.getRepository(User).update(reader.id, { status: "locked" });
    await expect(
      oauth.finish("fixture-code", locked.state, locked.state),
    ).rejects.toMatchObject({ status: 401 });
    await db.getRepository(User).update(reader.id, { status: "active" });
  });

  it('lets Admin authorize and select the central repository account without exposing its token', async () => {
    const begin = await centralAuth.begin(admin.id);
    expect(new URL(begin.authorizeUrl).searchParams.get('scope')).toBe('read:user public_repo');
    global.fetch = jest.fn(async () => new Response(JSON.stringify({ access_token: 'central-fixture-token', scope: 'read:user public_repo' }), { status: 200 })) as typeof fetch;
    expect(await centralAuth.finish('code', begin.state, begin.state)).toBe('http://localhost:3001/admin/settings?github=connected');
    expect(await centralAccount.select(admin.id)).toMatchObject({ ready: true, login: 'platform-owner' });
    expect(await centralAccount.status()).toMatchObject({ ready: true });
    const [account] = await db.query('SELECT * FROM github_repository_account WHERE id=1');
    expect(account.userId.toLowerCase()).toBe(admin.id.toLowerCase());
    expect(JSON.stringify(account)).not.toContain('central-fixture-token');
  });

  it('requests identity-only teacher OAuth and rejects teacher selection of the shared account', async () => {
    const begin = await centralAuth.begin(owner.id);
    expect(new URL(begin.authorizeUrl).searchParams.get('scope')).toBe('read:user');
    await expect(centralAccount.select(owner.id)).rejects.toMatchObject({ status: 403 });
  });

  it('creates a centrally owned named repository and invites both teacher and student using real membership SQL', async () => {
    const studentId = Math.floor(Math.random() * 1000000000) + 3000000000;
    await db.query("INSERT INTO github_connections(userId,githubUserId,login,tokenCiphertext,scopes) VALUES(@0,@1,'linked-student',@2,'read:user')", [student.id, studentId, sealToken('student-token', centralKey, student.id.toLowerCase())]);
    await db.getRepository(InternshipSession).update(sessionId, { status: 'active', name: 'Lớp Đồ Án 01', startDate: new Date('2026-10-19T00:00:00Z') });
    let remote: { id: number; name: string; owner: typeof centralIdentity; private: boolean; description: string; html_url: string; default_branch: string } | undefined;
    const calls: string[] = [];
    const client = { call: jest.fn(async (path: string, token: string, method = 'GET', body?: { name: string; description: string }) => {
      expect(token).toBe('central-fixture-token');
      calls.push(`${method} ${path}`);
      if (path === '/user') return centralIdentity;
      if (/^\/user\/\d+$/.test(path)) { const id = Number(path.split('/').pop()); return { id, login: `linked-${id}` }; }
      if (path === '/user/repos' && method === 'POST') {
        remote = { id: studentId + 1, name: body!.name, owner: centralIdentity, private: false, description: body!.description, html_url: `https://github.com/platform-owner/${body!.name}`, default_branch: 'main' };
        return remote;
      }
      if (path.includes('/collaborators/') && method === 'PUT') return undefined;
      if (path.includes('/invitations?')) return [];
      if (path.includes('/collaborators/')) throw new GithubApiError(404);
      if (path.startsWith('/repos/')) { if (!remote) throw new GithubApiError(404); return remote; }
      throw new Error('Unexpected fixture GitHub API request');
    }) };
    const repos = new GithubRepositoriesService(db, centralAuth, client as unknown as GithubClient, permissions, { register: jest.fn() } as unknown as GithubWebhookService, centralAccount, new GithubInvitationsService(db, client as unknown as GithubClient, { ready: () => false } as unknown as CommunicationsService));
    await repos.provision(sessionId, owner.id);
    const repo = await repos.read(sessionId);
    expect(repo?.ownerUserId.toLowerCase()).toBe(admin.id.toLowerCase());
    expect(repo?.repoName).toBe(`vintern-project-lop-do-an-01-20261019-${sessionId.slice(0, 8).toLowerCase()}`);
    expect(calls.filter(call => call.startsWith('PUT ') && call.includes('/collaborators/'))).toHaveLength(2);
    const members = await db.query('SELECT userId,status FROM session_repo_members WHERE sessionId=@0', [sessionId]);
    expect(members).toHaveLength(2);
    expect(members.every((member: { status: string }) => member.status === 'accepted')).toBe(true);
    await repos.provision(sessionId, owner.id);
    expect(calls.filter(call => call === 'POST /user/repos')).toHaveLength(1);
  });

  it('prevents disconnecting the selected central account', async () => {
    await expect(centralAuth.disconnect(admin.id)).rejects.toMatchObject({ status: 409 });
    expect((await centralAuth.connection(admin.id))?.githubUserId.toString()).toBe(centralIdentity.id.toString());
  });

  it('does not silently relink the selected central account to a different GitHub identity', async () => {
    const auth = new GithubAuthService(db, centralConfig, { call: jest.fn(async () => ({ id: centralIdentity.id + 5, login: 'different-account' })) } as unknown as GithubClient, permissions);
    const begin = await auth.begin(admin.id);
    global.fetch = jest.fn(async () => new Response(JSON.stringify({ access_token: 'wrong-fixture-token', scope: 'read:user public_repo' }), { status: 200 })) as typeof fetch;
    await expect(auth.finish('code', begin.state, begin.state)).rejects.toMatchObject({ status: 409 });
    expect((await centralAuth.connection(admin.id))?.githubUserId.toString()).toBe(centralIdentity.id.toString());
  });
  it('refuses an unexpired repository-owner token after the application account is locked', async () => {
    await db.getRepository(User).update(admin.id, { status: 'locked' });
    try {
      await expect(centralAuth.token(admin.id)).rejects.toMatchObject({ status: 503, response: { code: 'GITHUB_ACCOUNT_INACTIVE' } });
      await expect(centralAccount.credentials()).rejects.toMatchObject({ status: 503 });
    } finally {
      await db.getRepository(User).update(admin.id, { status: 'active' });
    }
  });
  it('never replays an unknown repository-create outcome when subsequent readback is temporarily 404',async()=>{
    const session=await db.getRepository(InternshipSession).save({code:randomUUID(),name:'Unknown creation fixture',leadInstructorId:owner.id,status:'active',startDate:new Date(),endDate:new Date(Date.now()+86400000)});
    let posts=0,visible=false,remote:{id:number;name:string;owner:typeof centralIdentity;private:boolean;description:string;html_url:string;default_branch:string}|undefined;
    const client={call:jest.fn(async(path:string,_token:string,method='GET',body?:{name:string;description:string})=>{
      if(path==='/user')return centralIdentity;
      if(path==='/user/repos'&&method==='POST'){posts++;remote={id:centralIdentity.id+123,name:body!.name,owner:centralIdentity,private:false,description:body!.description,html_url:'https://github.com/platform-owner/'+body!.name,default_branch:'main'};throw new TypeError('Synthetic response lost after acceptance');}
      if(path.startsWith('/repos/')){if(!visible||!remote)throw new GithubApiError(404);return remote;}
      throw Error('Unexpected fake creation endpoint');
    })};
    const repos=new GithubRepositoriesService(db,centralAuth,client as unknown as GithubClient,permissions,{register:jest.fn()} as unknown as GithubWebhookService,centralAccount,{} as GithubInvitationsService);
    jest.spyOn(repos,'invite').mockResolvedValue({processed:0,skipped:0,batchLimit:20});
    await repos.provision(session.id,owner.id);expect(posts).toBe(1);
    await repos.provision(session.id,owner.id);expect(posts).toBe(1);
    visible=true;await repos.provision(session.id,owner.id);expect(posts).toBe(1);expect((await repos.read(session.id))?.status).toBe('ready');
  });
  async function rejectedCreationFixture(upstreamStatus=429){
    const session=await db.getRepository(InternshipSession).save({code:randomUUID(),name:'Creation recovery fixture',leadInstructorId:owner.id,status:'active',startDate:new Date(),endDate:new Date(Date.now()+86400000)}),counts={posts:0};
    const client={call:jest.fn(async(path:string,_token:string,method='GET')=>{if(path==='/user')return centralIdentity;if(path==='/user/repos'&&method==='POST'){counts.posts++;throw new GithubApiError(upstreamStatus);}if(path.startsWith('/repos/'))throw new GithubApiError(404);throw Error('Unexpected fake creation endpoint');})};
    const repos=new GithubRepositoriesService(db,centralAuth,client as unknown as GithubClient,permissions,{register:jest.fn()} as unknown as GithubWebhookService,centralAccount,{} as GithubInvitationsService);
    return {session,counts,repos};
  }
  it('backs off definite creation rejections and stops automatic attempts at the terminal budget',async()=>{
    const f=await rejectedCreationFixture();await f.repos.provision(f.session.id,owner.id);expect(f.counts.posts).toBe(1);expect((await f.repos.read(f.session.id))?.creationState).toBe('definite_failed');
    await f.repos.provision(f.session.id,owner.id);expect(f.counts.posts).toBe(1);
    for(let attempt=2;attempt<=3;attempt++){await db.query('UPDATE session_repositories SET nextCreationAttemptAt=DATEADD(second,-1,SYSUTCDATETIME()) WHERE sessionId=@0',[f.session.id]);await f.repos.provision(f.session.id,owner.id);expect(f.counts.posts).toBe(attempt);}
    expect((await f.repos.read(f.session.id))?.creationState).toBe('exhausted');await f.repos.provision(f.session.id,owner.id);expect(f.counts.posts).toBe(3);expect((await db.query('SELECT COUNT(*) n FROM repository_creation_attempts WHERE sessionId=@0 AND status=\'rejected\'',[f.session.id]))[0].n).toBe(3);
  });
  it('recovers a crashed dispatch checkpoint conservatively without issuing a POST on missing readback',async()=>{
    const f=await rejectedCreationFixture(),lease=randomUUID();
    await db.query("INSERT INTO session_repositories(sessionId,ownerUserId,githubOwnerId,ownerLogin,repoName,status,leaseId,creationState) VALUES(@0,@1,@2,'platform-owner',@3,'provisioning',@4,'unattempted')",[f.session.id,admin.id,centralIdentity.id,'recovery-'+f.session.id,lease]);
    const attempt=await beginRepositoryCreation(db,f.session.id,lease,owner.id);await db.query('UPDATE session_repositories SET updatedAt=DATEADD(minute,-4,SYSUTCDATETIME()) WHERE sessionId=@0',[f.session.id]);
    await f.repos.provision(f.session.id,owner.id);expect(f.counts.posts).toBe(0);expect((await f.repos.read(f.session.id))?.creationState).toBe('uncertain');expect((await db.query('SELECT status,errorCode FROM repository_creation_attempts WHERE id=@0',[attempt]))[0]).toEqual({status:'uncertain',errorCode:'GITHUB_CREATION_INTERRUPTED'});
  });
  it('does not dispatch when its persistent attempt/audit transaction rolls back',async()=>{
    const f=await rejectedCreationFixture();await db.query("CREATE TRIGGER dbo.creation_dispatch_audit_failure ON audit_logs AFTER INSERT AS BEGIN IF EXISTS(SELECT 1 FROM inserted WHERE action='github.repository_creation.dispatched') THROW 51000,'Synthetic dispatch audit failure',1; END");
    try{await f.repos.provision(f.session.id,owner.id);expect(f.counts.posts).toBe(0);expect((await db.query('SELECT COUNT(*) n FROM repository_creation_attempts WHERE sessionId=@0',[f.session.id]))[0].n).toBe(0);expect((await f.repos.read(f.session.id))?.creationState).toBe('unattempted');}
    finally{await db.query('DROP TRIGGER dbo.creation_dispatch_audit_failure');}
  });
  it.each([408,500,502,503,504])('treats POST HTTP %i as an unknown outcome rather than an automatic replay',async status=>{
    const f=await rejectedCreationFixture(status);await f.repos.provision(f.session.id,owner.id);await f.repos.provision(f.session.id,owner.id);expect(f.counts.posts).toBe(1);expect((await f.repos.read(f.session.id))?.creationState).toBe('uncertain');
  });
  it('uses the SQL lease clock instead of application clock skew before recovering provisioning',async()=>{
    const f=await rejectedCreationFixture();await db.query("INSERT INTO session_repositories(sessionId,ownerUserId,githubOwnerId,ownerLogin,repoName,status,leaseId,creationState) VALUES(@0,@1,@2,'platform-owner',@3,'provisioning',NEWID(),'unattempted')",[f.session.id,admin.id,centralIdentity.id,'clock-'+f.session.id]);
    const original=Date.now(),clock=jest.spyOn(Date,'now').mockReturnValue(original+3600000);
    try{await f.repos.provision(f.session.id,owner.id);expect(f.counts.posts).toBe(0);expect((await f.repos.read(f.session.id))?.status).toBe('provisioning');}finally{clock.mockRestore();}
  });
  it('rechecks session authority after readback and never dispatches from stale instructor context',async()=>{
    const session=await db.getRepository(InternshipSession).save({code:randomUUID(),name:'Stale creation context',leadInstructorId:owner.id,status:'active',startDate:new Date(),endDate:new Date(Date.now()+86400000)});let posts=0;
    const client={call:jest.fn(async(path:string,_token:string,method='GET')=>{if(path==='/user'){await db.getRepository(InternshipSession).update(session.id,{leadInstructorId:reader.id});return centralIdentity;}if(path==='/user/repos'&&method==='POST'){posts++;throw Error('Stale mutation forbidden');}throw new GithubApiError(404);})};
    const repos=new GithubRepositoriesService(db,centralAuth,client as unknown as GithubClient,permissions,{register:jest.fn()} as unknown as GithubWebhookService,centralAccount,{} as GithubInvitationsService);
    await expect(repos.provision(session.id,owner.id)).rejects.toMatchObject({status:403});expect(posts).toBe(0);expect((await db.query('SELECT COUNT(*) n FROM repository_creation_attempts WHERE sessionId=@0',[session.id]))[0].n).toBe(0);
  });
});
