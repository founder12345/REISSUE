import type { PoolClient } from 'pg';
import { csvCell } from '../brand';
import { engineSchemas, type DemandExportRow, type EngineQuery } from './contracts';
import { decodeCursor, one, page } from './db';

export async function aggregateExport(client:PoolClient, brandId:string, query:EngineQuery) {
  await one(client,'SELECT brand_id FROM reissue_engine.workspaces WHERE brand_id=$1',[brandId]);
  const limit=query.limit??20;
  const {rows}=await client.query<DemandExportRow>(`
    WITH products AS MATERIALIZED (
      SELECT p.id,p.name,c.lifecycle FROM reissue_engine.product_controls c JOIN public.product_records p ON p.id=c.product_id
      WHERE c.brand_id=$1 AND ($2::bigint IS NULL OR p.id<$2)
      ORDER BY p.id DESC LIMIT $3
    )
    SELECT p.id AS "productId",p.name,p.lifecycle,(stats.data->>'sampleSize')::int AS "verifiedRequests",
      stats.data->>'confidence' AS confidence FROM products p
    CROSS JOIN LATERAL (SELECT reissue_engine.product_verified_summary($1,p.id) AS data) stats
    ORDER BY p.id DESC`,[brandId,decodeCursor(query.cursor,engineSchemas.id),limit+1]);
  const result=page(rows,limit,row=>row.productId);
  if (query.format!=='csv') return result;
  const header=['productId','name','lifecycle','verifiedRequests','confidence'];
  const body=[header.join(','),...result.items.map(row=>header.map(key=>csvCell(row[key as keyof typeof row])).join(','))].join('\r\n')+'\r\n';
  const headers:Record<string,string>={
    'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="reissue-demand.csv"','Cache-Control':'private, no-store',
  };
  if (result.nextCursor) headers['X-Next-Cursor']=result.nextCursor;
  return new Response(body,{headers});
}
