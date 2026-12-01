import type { PoolClient } from 'pg';
import { z } from 'zod';
import { engineSchemas, type DemandSignal, type EngineQuery } from './contracts';
import { decodeCursor, one, page, requireRow } from './db';

const projection=`product_id AS "productId",campaign_id AS "campaignId",source,source_brand_slug AS "brandSlug",
  willingness_minor AS "willingnessMinor",currency,variant,purchase_intent AS "purchaseIntent",created_at AS "createdAt"`;
const nil='00000000-0000-0000-0000-000000000000';
const demandCursor=z.string().transform(value=>value.split(':')).pipe(z.tuple([engineSchemas.id,engineSchemas.uuid]));

export async function ownDemand(client:PoolClient, actor:string, query:EngineQuery) {
  const limit=query.limit??20;
  const [product,scope]=decodeCursor(query.cursor,demandCursor)??[null,null];
  const {rows}=await client.query<DemandSignal>(`SELECT ${projection} FROM reissue_engine.demand
    WHERE user_id=$1 AND ($2::bigint IS NULL OR (product_id,scope)<($2,$3::uuid))
    ORDER BY product_id DESC,scope DESC LIMIT $4`,[actor,product,scope,limit+1]);
  return page(rows,limit,row=>row.productId+':'+(row.campaignId??nil));
}
export async function submitDemand(client:PoolClient, actor:string, productId:string, input:z.output<typeof engineSchemas.demand>) {
  const key=[productId,actor,input.campaignId??nil];
  const lookup=`SELECT ${projection} FROM reissue_engine.demand WHERE product_id=$1 AND user_id=$2 AND scope=$3`;
  const {rows:[existing]}=await client.query<DemandSignal>(lookup,key);
  if (existing) return existing;
  const {rows:[inserted]}=await client.query<DemandSignal>(`INSERT INTO reissue_engine.demand(product_id,user_id,campaign_id,source,source_brand_slug,
    willingness_minor,currency,variant,purchase_intent) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
    ON CONFLICT(product_id,user_id,scope) DO NOTHING RETURNING ${projection}`,[
      productId,actor,input.campaignId??null,input.source,input.brandSlug??null,input.willingnessMinor??null,
      input.currency??null,input.variant??null,input.purchaseIntent??null,
    ]);
  return inserted??requireRow((await client.query<DemandSignal>(lookup,key)).rows[0]);
}
async function lockOwnSignal(client:PoolClient,productId:string,scope:string) {
  const {found}=await one<{found:boolean}>(client,'SELECT reissue_engine.lock_own_signal($1,$2) AS found',[productId,scope]);
  return found;
}

export async function correctDemand(client:PoolClient, actor:string, productId:string, campaignId:string|undefined,
  input:z.output<typeof engineSchemas.demandCorrection>) {
  const scope=campaignId??nil;
  if (!await lockOwnSignal(client,productId,scope)) return requireRow(null);
  return one<DemandSignal>(client,`UPDATE reissue_engine.demand SET willingness_minor=$4,currency=$5,variant=$6,purchase_intent=$7
    WHERE product_id=$1 AND user_id=$2 AND scope=$3 RETURNING ${projection}`,[
      productId,actor,scope,input.willingnessMinor??null,input.currency??null,input.variant??null,input.purchaseIntent??null,
    ]);
}
export async function withdrawDemand(client:PoolClient, actor:string, productId:string, campaignId?:string) {
  const scope=campaignId??nil;
  if (!await lockOwnSignal(client,productId,scope)) return {withdrawn:false};
  const {rowCount}=await client.query('DELETE FROM reissue_engine.demand WHERE product_id=$1 AND user_id=$2 AND scope=$3',
    [productId,actor,scope]);
  return {withdrawn:rowCount===1};
}
export function exportOwnDemand(client:PoolClient, actor:string) {
  return one(client,`SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d."createdAt"),'[]') AS signals
    FROM (SELECT ${projection} FROM reissue_engine.demand WHERE user_id=$1) d`,[actor]);
}
