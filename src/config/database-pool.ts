/** Per API process; multiple API/worker replicas multiply these limits. Not a SQL capacity claim. */
export function databasePool(env:NodeJS.ProcessEnv){
 const integer=(key:string,fallback:number,min:number,max:number)=>{const n=Number(env[key]??fallback);if(!Number.isSafeInteger(n)||n<min||n>max)throw Error(`CONFIG ERROR: invalid ${key}`);return n;};
 const min=integer('DB_POOL_MIN',0,0,128),max=integer('DB_POOL_MAX',10,1,128);
 if(min>max)throw Error('CONFIG ERROR: DB_POOL_MIN exceeds DB_POOL_MAX');
 return {pool:{min,max,idleTimeoutMillis:integer('DB_POOL_IDLE_TIMEOUT_MS',30000,1000,600000),acquireTimeoutMillis:integer('DB_POOL_ACQUIRE_TIMEOUT_MS',15000,1000,120000)},requestTimeout:integer('DB_REQUEST_TIMEOUT_MS',15000,1000,180000)};
}
