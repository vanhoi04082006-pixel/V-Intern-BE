import { databasePool } from './database-pool';
it('bounds SQL connections per process and rejects invalid/inverted limits',()=>{
 expect(databasePool({DB_POOL_MAX:'4',DB_POOL_MIN:'0'})).toMatchObject({pool:{max:4,min:0},requestTimeout:15000});
 for(const env of [{DB_POOL_MAX:'0'},{DB_POOL_MAX:'1',DB_POOL_MIN:'2'},{DB_POOL_MAX:'10000'},{DB_REQUEST_TIMEOUT_MS:'NaN'},{DB_POOL_ACQUIRE_TIMEOUT_MS:'-1'}])expect(()=>databasePool(env)).toThrow('CONFIG ERROR');
});
