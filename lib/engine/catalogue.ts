import type { PoolClient } from 'pg';
import type { z } from 'zod';
import { engineSchemas, type DemandIntelligence, type EngineQuery, type PublicArchive, type PublicCampaign, type PublicProduct, type ProductDetails, type ProductIntelligence } from './contracts';
import { audit, decodeCursor, EngineError, one, page, requireRow } from './db';
import { assessOpportunity, productionScenarios } from './feasibility';
import { workspaceRole } from './workspaces';

type Editorial=z.output<typeof engineSchemas.editorial>;
type Source=z.output<typeof engineSchemas.channels>;
type ProposedTerms={
  currency:string; priceMinor:number;
  productionRequirements:{ minimumOrderQuantity?:number; manufacturingCostMinor?:number; fixedCostMinor?:number; variableCostMinor?:number };
};
const publicFields=`id,slug,name,description,brand_id AS "brandId",brand_slug AS "brandSlug",brand_name AS "brandName",
  category,release_year AS "releaseYear",release_date AS "releaseDate",history,colours,materials,variants,sizes,authorized_image_url AS "authorizedImageUrl",
  lifecycle,archive,discover,embedded`;
const privateFields=`p.id,p.slug,p.name,p.description,p.model,p.brand_id AS "brandId",c.slug AS category,p.release_year AS "releaseYear",
  p.discontinued_year AS "discontinuedYear",p.lifecycle_status='discontinued' AS "discontinuedConfirmed",p.colours,p.materials,p.variants,
  p.release_date::text AS "releaseDate",p.history,x.sizes,x.specs,x.authorized_image_url AS "authorizedImageUrl",x.lifecycle,x.feasibility,x.exclusions,
  x.discontinuation_reason AS "discontinuationReason",x.decision_reason AS "decisionReason",
  jsonb_build_object('kind',x.source_kind,'reference',x.source_reference,'rights',x.source_rights,'retrievedOn',x.source_retrieved_on) AS provenance,
  jsonb_build_object('archive',x.archive,'discover',x.discover,'embedded',x.embedded,'evidence',x.publication_evidence,
    'publishedAt',x.published_at) AS publication`;
const privateTables=`reissue_engine.product_controls x JOIN public.product_records p ON p.id=x.product_id
  JOIN public.categories c ON c.id=p.category_id`;

export async function catalogueList(client:PoolClient, query:EngineQuery, brandSlug?:string) {
  const limit=query.limit??20;
  const {rows}=await client.query<PublicProduct>(`SELECT ${publicFields} FROM reissue_engine.public_products
    WHERE ($1::text IS NULL AND discover OR brand_slug=$1 AND archive)
      AND ($2::bigint IS NULL OR id<$2)
      AND ($3::text IS NULL OR search_document @@ websearch_to_tsquery('simple',$3))
    ORDER BY id DESC LIMIT $4`,[brandSlug??null,decodeCursor(query.cursor,engineSchemas.id),query.q??null,limit+1]);
  return page(rows,limit,row=>row.id);
}
export async function publicArchive(client:PoolClient, slug:string, query:EngineQuery) {
  const brand=await one<PublicArchive['brand']>(client,`SELECT brand_id AS id,brand_slug AS slug,brand_name AS name,
    archive_intro AS intro,accent_hex AS "accentHex" FROM reissue_engine.public_archives WHERE brand_slug=$1`,[slug]);
  return {brand,products:await catalogueList(client,query,slug)};
}
export async function publicProduct(client:PoolClient, id:string, query:EngineQuery) {
  const source:Source=query.source??'discover';
  if ((source==='discover')!==(query.brandSlug===undefined)) {
    throw new EngineError(400,'INVALID_INPUT','Archive and embedded sources require the brand slug.');
  }
  const product=await one<PublicProduct>(client,`SELECT ${publicFields} FROM reissue_engine.public_products
    WHERE id=$1 AND ($2='discover' AND discover OR $2='archive' AND archive AND brand_slug=$3
      OR $2='embedded' AND embedded AND brand_slug=$3)`,[id,source,query.brandSlug??null]);
  const {rows:[campaign]}=await client.query<PublicCampaign>(`SELECT id,product_id AS "productId",title,opens_at AS "opensAt",
    closes_at AS "closesAt",currency,price_minor AS "priceMinor",variants FROM reissue_engine.public_campaigns
    WHERE product_id=$1 AND ($2::uuid IS NULL OR id=$2)`,[id,query.campaignId??null]);
  if (query.campaignId && !campaign) throw new EngineError(404,'NOT_FOUND','Campaign unavailable.');
  return {product,campaign:campaign??null,acceptingDemand:product.lifecycle==='R1'||product.lifecycle==='R2'};
}
export async function privateProduct(client:PoolClient, brandId:string, productId:string) {
  return one<ProductDetails>(client,`SELECT ${privateFields} FROM ${privateTables} WHERE x.brand_id=$1 AND p.id=$2`,[brandId,productId]);
}
export async function brandProducts(client:PoolClient, brandId:string, query:EngineQuery) {
  await one(client,'SELECT brand_id FROM reissue_engine.workspaces WHERE brand_id=$1',[brandId]);
  const limit=query.limit??20;
  const {rows}=await client.query<ProductDetails>(`SELECT ${privateFields} FROM ${privateTables}
    WHERE x.brand_id=$1 AND ($2::bigint IS NULL OR p.id<$2) ORDER BY p.id DESC LIMIT $3`,
    [brandId,decodeCursor(query.cursor,engineSchemas.id),limit+1]);
  return page(rows,limit,row=>row.id);
}
async function categoryId(client:PoolClient, slug:string) {
  const {rows:[category]}=await client.query<{id:string}>('SELECT id FROM public.categories WHERE slug=$1',[slug]);
  if (!category) throw new EngineError(400,'INVALID_INPUT','Unknown category.');
  return category.id;
}

export async function lockProduct(client:PoolClient, brandId:string, productId:string) {
  return one<{product_id:string;lifecycle:string}>(client,`SELECT product_id,lifecycle FROM reissue_engine.product_controls
    WHERE brand_id=$1 AND product_id=$2 FOR NO KEY UPDATE`,[brandId,productId]);
}

export async function editProduct(client:PoolClient, actor:string, brandId:string, existingId:string|null, input:Editorial) {
  await workspaceRole(client,brandId,['owner','editor']);
  const params=[input.slug,input.name,await categoryId(client,input.category),input.description,input.model,input.releaseDate?Number(input.releaseDate.slice(0,4)):input.releaseYear,
    input.discontinuedYear,input.discontinuedConfirmed?'discontinued':'unknown',input.colours,input.materials,input.variants,brandId];
  const controls=[input.discontinuationReason,input.provenance.kind,input.provenance.reference,input.provenance.rights,
    input.provenance.retrievedOn,input.specs,input.sizes,input.authorizedImageUrl];
  if (!existingId) {
    const {id}=await one<{id:string}>(client,`INSERT INTO public.product_records(slug,name,category_id,description,model,release_year,
      discontinued_year,lifecycle_status,colours,materials,variants,brand_id,release_date,history,engine_managed)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,true) RETURNING id`,[...params,input.releaseDate??null,input.history??null]);
    await client.query(`INSERT INTO reissue_engine.product_controls(discontinuation_reason,source_kind,source_reference,source_rights,
      source_retrieved_on,specs,sizes,authorized_image_url,brand_id,product_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [...controls,brandId,id]);
    await audit(client,brandId,actor,'product.created',id);
    return privateProduct(client,brandId,id);
  }
  const product=await lockProduct(client,brandId,existingId);
  if (!input.discontinuedConfirmed && !['Draft','RX'].includes(product.lifecycle)) {
    throw new EngineError(409,'CONFLICT','Review eligibility before removing confirmed discontinuation.');
  }
  const active=await client.query(`SELECT 1 FROM reissue_engine.campaigns WHERE product_id=$1 AND status IN ('active','paused')`,[existingId]);
  if (active.rowCount) throw new EngineError(409,'CONFLICT','Close the current campaign before editing product details.');
  await client.query(`UPDATE reissue_engine.product_controls SET discontinuation_reason=$1,source_kind=$2,source_reference=$3,
    source_rights=$4,source_retrieved_on=$5,specs=$6,sizes=$7,authorized_image_url=$8,archive=false,discover=false,embedded=false,
    publication_evidence=NULL,published_at=NULL WHERE brand_id=$9 AND product_id=$10`,[...controls,brandId,existingId]);
  await client.query(`UPDATE public.product_records SET slug=$1,name=$2,category_id=$3,description=$4,model=$5,
    release_year=CASE WHEN NOT $14 AND release_date IS NOT NULL AND $6::int IS NULL THEN release_year ELSE $6 END,
    discontinued_year=$7,lifecycle_status=$8,colours=$9,materials=$10,variants=$11,
    release_date=CASE WHEN $14 THEN $15::date ELSE release_date END,
    history=CASE WHEN $16 THEN $17::text ELSE history END WHERE brand_id=$12 AND id=$13`,
    [...params,existingId,input.releaseDate!==undefined,input.releaseDate??null,input.history!==undefined,input.history??null]);
  await audit(client,brandId,actor,'product.edited',existingId,{publicationReset:true});
  return privateProduct(client,brandId,existingId);
}

export async function changeLifecycle(client:PoolClient, actor:string, brandId:string, productId:string,
  input:z.output<typeof engineSchemas.lifecycleDecision>) {
  await workspaceRole(client,brandId,input.status==='R4'?['owner']:['owner','editor']);
  const previous=await lockProduct(client,brandId,productId);
  if (previous.lifecycle===input.status) throw new EngineError(409,'CONFLICT','Choose a different lifecycle status.');
  if (input.status!=='R2') {
    const live=await client.query("SELECT 1 FROM reissue_engine.campaigns WHERE product_id=$1 AND status='active'",[productId]);
    if (live.rowCount) throw new EngineError(409,'CONFLICT','Pause the active campaign before changing product lifecycle.');
  }
  const reset=input.status==='RX'||input.status==='Draft';
  await client.query(`UPDATE reissue_engine.product_controls SET lifecycle=$3,feasibility=$4,exclusions=$5,decision_reason=$6,
    archive=archive AND NOT $7,discover=discover AND NOT $7,embedded=embedded AND NOT $7,
    publication_evidence=CASE WHEN $7 THEN NULL ELSE publication_evidence END,
    published_at=CASE WHEN $7 THEN NULL ELSE published_at END WHERE brand_id=$1 AND product_id=$2`,
    [brandId,productId,input.status,input.feasibility,input.exclusions,input.reason,reset]);
  await audit(client,brandId,actor,'product.lifecycle',productId,{from:previous.lifecycle,to:input.status,
    feasibility:input.feasibility,exclusions:input.exclusions,reason:input.reason});
  return privateProduct(client,brandId,productId);
}
export async function changePublication(client:PoolClient, actor:string, brandId:string, productId:string,
  input:z.output<typeof engineSchemas.publication>) {
  await workspaceRole(client,brandId,['owner']);
  await lockProduct(client,brandId,productId);
  const published=input.archive||input.discover||input.embedded;
  await client.query(`UPDATE reissue_engine.product_controls SET archive=$3,discover=$4,embedded=$5,publication_evidence=$6,
    published_at=CASE WHEN $7 THEN now() END WHERE brand_id=$1 AND product_id=$2`,
    [brandId,productId,input.archive,input.discover,input.embedded,input.evidence,published]);
  await audit(client,brandId,actor,'product.publication',productId,input);
  return privateProduct(client,brandId,productId);
}

export async function demandIntelligence(client:PoolClient, brandId:string, productId:string, campaignId:string|null = null) {
  const {data}=await one<{data:DemandIntelligence|null}>(client,'SELECT reissue_engine.product_intelligence($1,$2,$3) AS data',
    [brandId,productId,campaignId]);
  return requireRow(data);
}
export async function verifiedSample(client:PoolClient, brandId:string, productId:string, campaignId?:string) {
  const {data}=await one<{data:{sampleSize:number|null}|null}>(client,'SELECT reissue_engine.verified_sample($1,$2,$3) AS data',
    [brandId,productId,campaignId??null]);
  return requireRow(data).sampleSize;
}
export async function productIntelligence(client:PoolClient, brandId:string, productId:string, requestedCampaign?:string):Promise<ProductIntelligence> {
  const product=await one<{lifecycle:string;exclusions:string[];feasibility:string}>(client,
    'SELECT lifecycle,exclusions,feasibility FROM reissue_engine.product_controls WHERE brand_id=$1 AND product_id=$2',[brandId,productId]);
  const demand=await demandIntelligence(client,brandId,productId,requestedCampaign);
  const {rows:[campaign]}=await client.query<ProposedTerms & {id:string}>(`SELECT id,currency,price_minor AS "priceMinor",
    production_requirements AS "productionRequirements" FROM reissue_engine.campaigns
    WHERE brand_id=$1 AND product_id=$2 AND ($3::uuid IS NULL OR id=$3)
    ORDER BY created_at DESC,id DESC LIMIT 1`,[brandId,productId,requestedCampaign??null]);
  return {
    productId, campaignId:requestedCampaign??null, proposedCampaignId:campaign?.id??null, demand,
    opportunity:assessOpportunity({...product,demand,proposed:campaign?{
      currency:campaign.currency,priceMinor:campaign.priceMinor,...campaign.productionRequirements,
    }:undefined}),
    evidenceTypes:{ passiveInterest:'Legacy community activity',verifiedRequests:'Demand aggregates',
      statedPurchaseIntent:'Optional response categories',actualPurchases:'Reported campaign outcomes' },
  };
}

export async function scenariosForProduct(client:PoolClient, brandId:string, productId:string,
  input:z.output<typeof engineSchemas.scenarioSet>, query:EngineQuery) {
  const sampleSize=await verifiedSample(client,brandId,productId,query.campaignId);
  if (input.assumedRequests!==undefined) return productionScenarios(input.assumedRequests,input,'assumed');
  if (sampleSize===null) throw new EngineError(409,'INSUFFICIENT_SAMPLE','The observed sample is too small to report.');
  return productionScenarios(sampleSize,input,'observed');
}
