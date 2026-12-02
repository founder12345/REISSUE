import { Pool, type PoolClient, type QueryResultRow } from 'pg';

export class EngineError extends Error {
  constructor(public status:number, public code:string, message:string) { super(message); }
}

let pool:Pool|undefined;
export async function engineTransaction<T>(actor:string|null, run:(client:PoolClient)=>Promise<T>) {
  const preview=process.env.VERCEL_ENV==='preview';
  const productionUrl=process.env.ENGINE_DATABASE_URL;
  const connectionString=preview ? process.env.PREVIEW_ENGINE_DATABASE_URL : productionUrl;
  if (!connectionString || (preview && connectionString===productionUrl)) {
    throw new EngineError(503,'UNAVAILABLE','The Engine database is unavailable.');
  }
  pool ??= new Pool({ connectionString, max:5, connectionTimeoutMillis:4000, statement_timeout:8000, idleTimeoutMillis:10000 });
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const {rows:[role]}=await client.query<{blocked:boolean}>(`
      SELECT current_user<>session_user OR EXISTS (
        SELECT 1 FROM pg_roles WHERE (rolsuper OR rolbypassrls OR rolcreaterole) AND pg_has_role(oid,'MEMBER')
      ) OR EXISTS (
        SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE (n.nspname='reissue_engine' OR (n.nspname='public' AND c.relname='product_records'))
          AND pg_has_role(c.relowner,'MEMBER')
      ) AS blocked`);
    if (role.blocked) throw new EngineError(503,'UNAVAILABLE','The Engine database role is unavailable.');
    await client.query("SELECT set_config('reissue.actor',$1,true)",[actor??'']);
    const result=await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

export function requireRow<T>(row:T|undefined|null, message='Resource unavailable.'):T {
  if (row==null) throw new EngineError(404,'NOT_FOUND',message);
  return row;
}
export async function one<T extends QueryResultRow = QueryResultRow>(client:PoolClient, sql:string, values:unknown[] = []) {
  const {rows:[row]}=await client.query<T>(sql,values);
  return requireRow(row);
}
export async function verifiedActor(client:PoolClient) {
  const {rows:[row]}=await client.query<{id:string|null}>('SELECT reissue_engine.verified_actor() AS id');
  if (row.id===null) throw new EngineError(403,'VERIFICATION_REQUIRED','Verify your email to use this feature.');
  return row.id;
}
export async function audit(client:PoolClient, brandId:string, actor:string, action:string, target:string, details:object = {}) {
  await client.query('INSERT INTO reissue_engine.audit(brand_id,actor_id,action,target,details) VALUES($1,$2,$3,$4,$5)',
    [brandId,actor,action,target,details]);
}

export function page<T>(items:T[], limit:number, key:(row:T)=>string) {
  return {
    items:items.slice(0,limit),
    nextCursor:items.length>limit ? Buffer.from(key(items[limit-1])).toString('base64url') : null,
  };
}
export function decodeCursor<T>(cursor:string|undefined, schema:{parse:(value:unknown)=>T}) {
  if (!cursor) return null;
  const value=Buffer.from(cursor,'base64url');
  if (value.toString('base64url')!==cursor) throw new EngineError(400,'INVALID_INPUT','Invalid page cursor.');
  return schema.parse(value.toString('utf8'));
}
