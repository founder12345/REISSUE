import type { PoolClient } from 'pg';
import { z } from 'zod';
import { engineSchemas, type DemandIntelligence, type EngineQuery, type RankedProduct, type WorkspaceIntelligence } from './contracts';
import { decodeCursor, one, page, requireRow } from './db';

const rankCursor=z.string().transform(value=>value.split(':')).pipe(z.tuple([
  z.string().regex(/^\d{1,10}$/).transform(Number).pipe(z.number().int().min(0).max(2147483647)),engineSchemas.id,
]));

export async function workspaceIntelligence(client:PoolClient, brandId:string, query:EngineQuery):Promise<WorkspaceIntelligence> {
  const limit=query.limit??20;
  const [score,id]=decodeCursor(query.cursor,rankCursor)??[null,null];
  const {data,products}=await one<{data:DemandIntelligence|null;products:RankedProduct[]}>(client,`
    SELECT reissue_engine.brand_intelligence($1) AS data,
      coalesce((SELECT jsonb_agg(jsonb_build_object('productId',product_id::text,'name',name,
        'lifecycle',lifecycle,'verifiedRequests',verified_requests) ORDER BY rank_score DESC,product_id DESC)
      FROM reissue_engine.popular_products($1,$2,$3,$4)),'[]') AS products`,[brandId,score,id,limit+1]);
  return {brandId,demand:requireRow(data),popularity:page(products,limit,row=>(row.verifiedRequests??0)+':'+row.productId)};
}
