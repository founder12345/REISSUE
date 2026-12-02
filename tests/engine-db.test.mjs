import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const database=process.env.TEST_ENGINE_SQL_DATABASE_URL;
const sqlOptions={skip:database ? false : 'Set TEST_ENGINE_SQL_DATABASE_URL to a disposable migrated database'};

async function databaseTest(run) {
  const url=new URL(database);
  assert.ok(['localhost','127.0.0.1','[::1]'].includes(url.hostname),'Use disposable local PostgreSQL data');
  const pool=new pg.Pool({connectionString:database});
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    await run(client);
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
}

test('database transition rules exhaustively match the approved lifecycle matrix',sqlOptions,()=>databaseTest(async client=>{
  const states=['Draft','R1','R2','R3','R4','R5','RX'];
  const expected={
    Draft:['R1','RX'],R1:['R2','RX'],R2:['R1','R3','RX'],
    R3:['R2','R4','RX'],R4:['R3','R5','RX'],R5:['RX'],RX:['Draft'],
  };
  const {rows}=await client.query(`SELECT old.value AS old,next.value AS next,
    reissue_engine.valid_product_transition(old.value,next.value) AS allowed
    FROM unnest($1::text[]) old(value) CROSS JOIN unnest($1::text[]) next(value)`,[states]);
  assert.equal(rows.length,49);
  for (const row of rows) assert.equal(row.allowed,expected[row.old].includes(row.next),row.old+' → '+row.next);
}));

test('daily rollups reconcile cross-product identity, growth, preference corrections, withdrawal and erasure',sqlOptions,
  ()=>databaseTest(async client=>{
    const prefix='phase2-sql-'+Date.now();
    const row=async (sql,values=[]) => (await client.query(sql,values)).rows[0];
    const {id:brand}=await row('INSERT INTO brands(slug,name) VALUES($1,$1) RETURNING id',[prefix]);
    const {id:owner}=await row(`INSERT INTO profiles(email,name,email_verified_at)
      VALUES($1,'Synthetic SQL owner',now()) RETURNING id`,[prefix+'@example.test']);
    const {id:category}=await row("SELECT id FROM categories WHERE slug='accessories'");
    await client.query('INSERT INTO reissue_engine.workspaces(brand_id,archive_enabled) VALUES($1,true)',[brand]);
    await client.query("INSERT INTO reissue_engine.members(brand_id,user_id,role) VALUES($1,$2,'owner')",[brand,owner]);
    const actor=id=>client.query("SELECT set_config('reissue.actor',$1,true)",[id]);
    await actor(owner);

    async function product(suffix) {
      const {id}=await row(`INSERT INTO product_records(slug,name,description,brand_id,category_id,lifecycle_status,engine_managed)
        VALUES($1,$1,'Synthetic historical entry',$2,$3,'discontinued',true) RETURNING id`,[prefix+'-'+suffix,brand,category]);
      await client.query(`INSERT INTO reissue_engine.product_controls(product_id,brand_id,source_kind,source_reference,source_rights,source_retrieved_on)
        VALUES($1,$2,'brand','Synthetic source','Synthetic access',current_date)`,[id,brand]);
      await client.query(`UPDATE reissue_engine.product_controls SET lifecycle='R1',decision_reason='Synthetic eligibility review',
        archive=true,discover=true,publication_evidence='Synthetic authorization',published_at=now() WHERE product_id=$1`,[id]);
      return id;
    }

    const first=await product('first');
    const second=await product('second');
    const {rows:consumers}=await client.query(`INSERT INTO profiles(email,name,email_verified_at)
      SELECT $1||n||'@example.test','Synthetic SQL consumer',now() FROM generate_series(1,11)n RETURNING id`,[prefix]);

    async function signal(id,productId,days,source) {
      await actor(id);
      await client.query(`INSERT INTO reissue_engine.demand(product_id,user_id,source,source_brand_slug,willingness_minor,currency,purchase_intent,created_at)
        VALUES($1,$2,$3,$4,5000,'EUR','likely',now()-$5::int*interval '1 day')`,[productId,id,source,source==='archive'?prefix:null,days]);
    }
    for (const [i,consumer] of consumers.entries()) {
      await signal(consumer.id,first,i<5?45:15,i<5?'archive':'discover');
    }
    const shared=consumers[0].id;
    await signal(shared,second,3,'discover');

    async function brandReport() {
      await actor(owner);
      return (await row('SELECT reissue_engine.brand_intelligence($1) AS data',[brand])).data;
    }
    const before=await brandReport();
    assert.equal(before.sampleSize,11);
    assert.deepEqual(before.origins,[{origin:'brand',count:5},{origin:'reissue',count:6}]);
    assert.deepEqual([before.recent30Days,before.previous30Days,before.growthRateBps],[6,5,2000]);
    assert.deepEqual(before.trendSeries.daily.map(bin=>bin.count),[6]);
    assert.deepEqual(before.trendSeries.weekly.map(bin=>bin.count),[5,6]);
    assert.equal(before.trendSeries.monthly.reduce((sum,bin)=>sum+bin.count,0),11);

    await actor(shared);
    await client.query("UPDATE reissue_engine.demand SET willingness_minor=8500 WHERE product_id=$1 AND user_id=$2",[first,shared]);
    assert.deepEqual((await brandReport()).priceSpecificIntent,[]);

    await actor(shared);
    await client.query('DELETE FROM reissue_engine.demand WHERE product_id=$1 AND user_id=$2',[first,shared]);
    const moved=await brandReport();
    assert.equal(moved.sampleSize,11);
    assert.deepEqual(moved.origins,[]);
    assert.equal(moved.previous30Days,null);
    assert.equal(moved.growthRateBps,null);
    assert.deepEqual(moved.priceSpecificIntent,[{currency:'EUR',lower_minor:5000,count:11}]);

    await client.query('DELETE FROM public.profiles WHERE id=$1',[shared]);
    assert.equal((await brandReport()).sampleSize,10);
    assert.equal((await row('SELECT count(*)::int AS n FROM reissue_engine.demand_scope_first WHERE user_id=$1',[shared])).n,0);
    assert.equal((await row('SELECT reissue_engine.product_intelligence($1,$2,NULL) AS data',[brand,second])).data.sampleSize,0);
  }));
