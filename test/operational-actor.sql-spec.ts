import {DataSource} from 'typeorm';
import source from '../src/database/data-source';
import {operationalActorCases,OPERATIONAL_ACTOR_CASE_NAMES} from './fixtures/operational-actor-cases';
describe('Transactional active Admin authority on isolated SQL',()=>{
 let db:DataSource,cases:Awaited<ReturnType<typeof operationalActorCases>>;
 beforeAll(async()=>{
  const database=process.env.E2E_DB_NAME??'';if(source.options.type!=='mssql'||!/^VIntern_E2E_CI_\d+_\d+$/.test(database)||process.env.DB_HOST!=='127.0.0.1')throw Error('Owned isolated SQL required');
  db=new DataSource({...source.options,database,logging:false});await db.initialize();cases=await operationalActorCases(db);
 },120000);
 afterAll(async()=>{if(db?.isInitialized)await db.destroy();});
 for(const [index,name]of OPERATIONAL_ACTOR_CASE_NAMES.entries())it(name,async()=>{await cases[index].run();});
});
