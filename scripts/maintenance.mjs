import pg from 'pg';
if(!process.env.DATABASE_URL)throw Error('Set DATABASE_URL for the intended environment.');
const apply=process.argv.includes('--apply');
const configuredDays=process.env.ENGINE_DEMAND_RETENTION_DAYS;
const retentionDays=configuredDays===undefined ? null : Number(configuredDays);
if(retentionDays!==null && (!/^\d+$/.test(configuredDays) || retentionDays<1 || retentionDays>3650)) {
  throw Error('ENGINE_DEMAND_RETENTION_DAYS must be a whole number between 1 and 3650.');
}
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});
const targets=[
  ['account_tokens','expires_at < now()'],['oauth_flows','expires_at < now()'],
  ['oauth_onboarding','expires_at < now()'],['sessions','expires_at < now()'],['rate_limits','expires_at < now()'],
  ['profiles',"verification_required AND email_verified_at IS NULL AND created_at < now()-interval '2 days'"],
  ['member_activity_days',"observed_on < (now() AT TIME ZONE 'UTC')::date-90"],
  ['search_events',"created_at < now()-interval '30 days'"],
];
try{
  if ((await pool.query("SELECT to_regclass('reissue_engine.invitations') IS NOT NULL AS installed")).rows[0].installed) {
    targets.push(['reissue_engine.invitations',"expires_at < now()-interval '30 days'"]);
    if (retentionDays!==null) targets.push(['reissue_engine.demand',"created_at < now()-$1::int*interval '1 day'",[retentionDays]]);
  }
  for(const [table,condition,values=[]] of targets){
    const preview=!apply?await pool.query(`SELECT count(*) FROM ${table} WHERE ${condition}`,values):null;
    const removed=apply?await pool.query(`DELETE FROM ${table} WHERE ${condition}`,values):null;
    console.log(table,preview?.rows[0].count??removed?.rowCount,apply?'removed':'eligible');
  }
}finally{await pool.end();}
