import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { DataSource } from 'typeorm';
import { PermissionsService } from '../rbac/permissions.service';
import { lockActiveAdmin } from '../rbac/active-admin';
import { backupHealthFilters, backupObservation, backupUuid, BackupObservation } from './backup-health.policy';
import { BackupInspector, BackupSource, inspectBackupSource, readBackupSources, unavailableBackupObservation } from './backup-health-inspector';

export const BACKUP_INSPECTOR=Symbol('BACKUP_INSPECTOR');
function measuredCount(value:unknown):number|null {
  if(value===null)return null;
  const parsed=typeof value==='string'&&/^\d+$/.test(value)?Number(value):value;
  if(typeof parsed!=='number'||!Number.isSafeInteger(parsed)||parsed<0)throw Error('BACKUP_OBSERVATION_NUMERIC_CONTRACT');
  return parsed;
}
@Injectable()
export class BackupHealthService implements OnApplicationBootstrap,OnModuleDestroy {
  private readonly logger=new Logger(BackupHealthService.name);
  private timer?:ReturnType<typeof setInterval>;
  private running?:Promise<void>;
  private readonly abort=new AbortController();
  private lastScanAt:string|null=null;
  private errorCode:string|null=null;
  private readonly inspector:BackupInspector;
  constructor(private readonly db:DataSource,private readonly config:ConfigService,private readonly permissions:PermissionsService,
    @Optional() @Inject(BACKUP_INSPECTOR) inspector?:BackupInspector) {this.inspector=inspector??inspectBackupSource;}
  status() {
    const enabled=Boolean(this.config.get<string>('BACKUP_MONITOR_CONFIG_FILE'));
    return {enabled,running:Boolean(this.running),intervalSeconds:300,lastScanAt:this.lastScanAt,errorCode:this.errorCode,
      scope:'Verified artifact integrity/freshness observations; SQL restore, off-host placement and production recovery objectives are separate gates.'};
  }
  onApplicationBootstrap() {
    if(!this.status().enabled||this.config.get('NODE_ENV')==='test')return;
    const run=()=>void this.scan().catch(()=>this.logger.error('Backup monitoring failed; inspect private configuration and SQL connectivity.'));
    this.timer=setInterval(run,300000);this.timer.unref();run();
  }
  async onModuleDestroy() {if(this.timer)clearInterval(this.timer);this.abort.abort();await this.running?.catch(()=>undefined);}
  scan():Promise<void> {
    if(this.running)return this.running;if(this.abort.signal.aborted||!this.status().enabled)return Promise.resolve();
    this.running=this.collect().finally(()=>{this.running=undefined;});return this.running;
  }
  private async collect() {
    const root=resolve(this.config.get<string>('PROJECT_STORAGE_ROOT',resolve(__dirname,'../../..')));
    const configurationHash=this.config.get<string>('BACKUP_MONITOR_CONFIG_SHA256','');
    try {
      const configured=await readBackupSources(root,this.config.get<string>('BACKUP_MONITOR_CONFIG_FILE',''),configurationHash);
      const slot=Math.floor(Date.now()/300000);
      for(const source of configured.sources) {
        if(this.abort.signal.aborted)return;
        let observation:BackupObservation;
        try {observation=backupObservation(await this.inspector(root,source,this.abort.signal));}
        catch {if(this.abort.signal.aborted)return;observation=unavailableBackupObservation(source);}
        if(this.abort.signal.aborted)return;
        await this.persist(source,configurationHash,slot,observation);
      }
      this.lastScanAt=new Date().toISOString();this.errorCode=null;
    }catch(error){this.errorCode='BACKUP_MONITOR_CONFIGURATION_OR_STORAGE_UNAVAILABLE';throw error;}
  }
  private async persist(source:BackupSource,configurationHash:string,slot:number,measurement:BackupObservation) {
    const eventKey=createHash('sha256').update(source.id+':'+configurationHash+':'+slot).digest('hex');
    await this.db.transaction(async em=>{
      const [existing]=await em.query('SELECT id FROM backup_health_observations WITH(UPDLOCK,HOLDLOCK) WHERE eventKey=@0',[eventKey]);
      if(existing)return;
      await em.query(`INSERT INTO backup_health_observations(id,eventKey,sourceId,sourceLabel,configurationHash,health,integrity,bundleCreatedAt,ageMs,maxAgeMs,verifiedBytes,sqlArtifactIncluded,alertsJson,manifestHash)
        VALUES(@0,@1,@2,@3,@4,@5,@6,@7,@8,@9,@10,@11,@12,@13)`,[randomUUID(),eventKey,source.id,source.label,configurationHash,measurement.health,measurement.integrity,
        measurement.bundleCreatedAt?new Date(measurement.bundleCreatedAt):null,measurement.ageMs,measurement.maxAgeMs,measurement.verifiedBytes,measurement.sqlArtifactIncluded,JSON.stringify(measurement.alerts),source.artifact.expectedManifestHash]);
    });
  }
  private async authorize(actor:string) {
    if(!await this.permissions.hasRole(actor,'admin'))throw new ForbiddenException('Backup operations is restricted to administrators.');
  }
  async history(actor:string,raw:unknown) {
    await this.authorize(actor);const f=backupHealthFilters(raw);
    return this.db.transaction('SERIALIZABLE',async em=>{
      await lockActiveAdmin(em,actor,'settings.read');
      const where=`FROM backup_health_observations o WHERE (@0 IS NULL OR o.sourceId=@0) AND (@1 IS NULL OR o.health=@1)
        AND (@2 IS NULL OR o.sourceLabel LIKE @2 ESCAPE '!' OR CONVERT(varchar(36),o.id) LIKE @2 ESCAPE '!')`;
      const params=[f.sourceId,f.health,f.search];
      const [count]=await em.query('SELECT COUNT_BIG(*) total '+where,params);
      const items:Array<Record<string,unknown>&{alertsJson:string}>=await em.query(`SELECT o.id,o.sourceId,o.sourceLabel,o.configurationHash,o.manifestHash,o.observedAt,o.health,o.integrity,o.bundleCreatedAt,o.ageMs,o.maxAgeMs,o.verifiedBytes,o.sqlArtifactIncluded,o.alertsJson,
        (SELECT COUNT(*) FROM backup_health_acknowledgements a WHERE a.observationId=o.id) acknowledgementCount ${where}
        ORDER BY o.observedAt DESC,o.id OFFSET @3 ROWS FETCH NEXT @4 ROWS ONLY`,[...params,(f.page-1)*f.pageSize,f.pageSize]);
      const [clock]=await em.query('SELECT SYSUTCDATETIME() observedAt');
      return {items:items.map(({alertsJson,...row})=>({...row,ageMs:measuredCount(row.ageMs),maxAgeMs:measuredCount(row.maxAgeMs),verifiedBytes:measuredCount(row.verifiedBytes),acknowledgementCount:measuredCount(row.acknowledgementCount),alerts:JSON.parse(alertsJson) as unknown,sqlRestore:'NOT VERIFIED',offHostCopy:'NOT VERIFIED'})),total:measuredCount(count.total),page:f.page,pageSize:f.pageSize,
        observedAt:clock.observedAt,monitor:this.status()};
    });
  }
  async latest(actor:string,raw:unknown={}) {
    await this.authorize(actor);const f=backupHealthFilters(raw);
    return this.db.transaction('SERIALIZABLE',async em=>{
      await lockActiveAdmin(em,actor,'settings.read');
      const ranked=`WITH ranked AS(
        SELECT id,sourceId,sourceLabel,observedAt,health,integrity,alertsJson,ROW_NUMBER() OVER(PARTITION BY sourceId ORDER BY observedAt DESC,id) rn FROM backup_health_observations)`;
      const where=`FROM ranked WHERE rn=1 AND (@0 IS NULL OR sourceId=@0) AND (@1 IS NULL OR health=@1) AND (@2 IS NULL OR sourceLabel LIKE @2 ESCAPE '!')`;
      const params=[f.sourceId,f.health,f.search];
      const [count]=await em.query(ranked+' SELECT COUNT_BIG(*) total '+where,params);
      const items:Array<Record<string,unknown>&{alertsJson:string}>=await em.query(ranked+`
        SELECT id,sourceId,sourceLabel,observedAt,health,integrity,alertsJson,
          CASE WHEN observedAt<DATEADD(minute,-15,SYSUTCDATETIME()) THEN 1 ELSE 0 END monitorStale ${where} ORDER BY sourceLabel,sourceId OFFSET @3 ROWS FETCH NEXT @4 ROWS ONLY`,[...params,(f.page-1)*f.pageSize,f.pageSize]);
      return {items:items.map(({alertsJson,...row})=>({...row,alerts:JSON.parse(alertsJson) as unknown})),total:measuredCount(count.total),page:f.page,pageSize:f.pageSize,monitor:this.status(),freshnessDefinition:'A monitoring observation older than15 minutes is stale. Historical healthy observations never prove current backup health.'};
    });
  }
  async acknowledge(actor:string,raw:unknown) {
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new BadRequestException('Invalid backup acknowledgement.');
    const input=raw as Record<string,unknown>;
    if(Object.keys(input).some(key=>!['requestId','observationId','reason'].includes(key))||!['investigating','maintenance','false_alarm'].includes(String(input.reason)))throw new BadRequestException('Invalid backup acknowledgement.');
    const requestId=backupUuid(input.requestId),observationId=backupUuid(input.observationId),reason=String(input.reason);
    const requestHash=createHash('sha256').update(JSON.stringify({observationId,reason})).digest('hex');
    return this.db.transaction(async em=>{
      await lockActiveAdmin(em,actor,'settings.update');
      const [prior]=await em.query('SELECT actorId,requestHash,observationId,reason FROM backup_health_acknowledgements WITH(UPDLOCK,HOLDLOCK) WHERE requestId=@0',[requestId]);
      if(prior){if(prior.actorId.toLowerCase()!==actor.toLowerCase()||prior.requestHash!==requestHash)throw new ConflictException('Acknowledgement intent changed.');return {requestId,observationId,reason,changesHealth:false};}
      const [observation]=await em.query('SELECT id,health FROM backup_health_observations WITH(HOLDLOCK) WHERE id=@0',[observationId]);
      if(!observation)throw new NotFoundException('Backup observation not found.');
      if(observation.health==='healthy')throw new ConflictException('This observation has no backup health warning to acknowledge.');
      await em.query('INSERT INTO backup_health_acknowledgements(requestId,actorId,requestHash,observationId,reason) VALUES(@0,@1,@2,@3,@4)',[requestId,actor,requestHash,observationId,reason]);
      await em.query("INSERT INTO audit_logs(actorId,action,targetType,targetId,detail) VALUES(@0,'backup.health.acknowledge','backup_observation',@1,@2)",[actor,observationId,JSON.stringify({requestId,reason,changesHealth:false})]);
      return {requestId,observationId,reason,changesHealth:false};
    });
  }
}
