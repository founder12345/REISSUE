import type { PoolClient } from 'pg';
import type { z } from 'zod';
import { engineSchemas, type EngineQuery, type Campaign, type CampaignHistory, type CommercialOutcome } from './contracts';
import { audit, decodeCursor, EngineError, one, page } from './db';
import { verifiedSample, lockProduct } from './catalogue';
import { productionScenarios } from './feasibility';
import { workspaceRole } from './workspaces';

type CampaignDraft=z.output<typeof engineSchemas.campaignDraft>;
const fields=`id,brand_id AS "brandId",product_id AS "productId",title,status,opens_at AS "opensAt",closes_at AS "closesAt",
  currency,price_minor AS "priceMinor",variants,production_requirements AS "productionRequirements",
  decision,decision_reason AS "decisionReason",closing_sample_size AS "closingSampleSize",scenario_snapshot AS "scenarioSnapshot",closed_at AS "closedAt",created_at AS "createdAt"`;
const outcomeFields=`id,campaign_id AS "campaignId",period_start::text AS "periodStart",period_end::text AS "periodEnd",covers_full_run AS "coversFullRun",
  units_manufactured AS "unitsManufactured",units_sold AS "unitsSold",returns,net_revenue_minor::text AS "netRevenueMinor",currency,
  source, campaign_expenses_minor::text AS "campaignExpensesMinor",covers_all_campaign_costs AS "coversAllCampaignCosts",matched_requests AS "matchedRequests",matched_buyers AS "matchedBuyers",cohort_evidence AS "cohortEvidence",
  status,review_evidence AS "reviewEvidence",created_at AS "createdAt"`;
type OutcomeRow=Omit<CommercialOutcome,'netRevenueMinor'|'campaignExpensesMinor'|'sellThroughBps'|'observedConversionBps'|'conversionDifferenceBps'|'scenarioComparison'> & {netRevenueMinor:string;campaignExpensesMinor:string|null};

function withScenarioOutputs(campaign:Campaign):Campaign {
  const snapshot=campaign.scenarioSnapshot;
  if (!snapshot) return campaign;
  const {demandBasis,currency,conservative,base,optimistic}=snapshot;
  if (base.estimatedRevenueMinor!==undefined) return campaign;
  const outputs=productionScenarios(demandBasis.requests,{
    currency,conservative:conservative.assumptions,base:base.assumptions,optimistic:optimistic.assumptions,
  },demandBasis.basis);
  return {...campaign,scenarioSnapshot:{
    ...snapshot,conservative:{...outputs.conservative,...conservative},base:{...outputs.base,...base},
    optimistic:{...outputs.optimistic,...optimistic},
  }};
}

export async function listCampaigns(client:PoolClient, brandId:string, query:EngineQuery) {
  await one(client,'SELECT brand_id FROM reissue_engine.workspaces WHERE brand_id=$1',[brandId]);
  const limit=query.limit??20;
  const {rows}=await client.query<Campaign & {outcome:OutcomeRow|null}>(`
    WITH entries AS MATERIALIZED (
      SELECT * FROM reissue_engine.campaigns WHERE brand_id=$1
      AND ($2::uuid IS NULL OR id<$2) AND ($4::bigint IS NULL OR product_id=$4)
      ORDER BY id DESC LIMIT $3
    )
    SELECT ${fields},(
      SELECT row_to_json(report) FROM (
        SELECT ${outcomeFields} FROM reissue_engine.outcomes o
        WHERE o.campaign_id=entries.id AND o.brand_id=$1 AND o.covers_full_run AND o.status<>'rejected'
        ORDER BY o.period_end DESC,o.id DESC LIMIT 1
      ) report
    ) AS outcome FROM entries ORDER BY id DESC`,
    [brandId,decodeCursor(query.cursor,engineSchemas.uuid),limit+1,query.productId??null]);
  return page(rows.map(({outcome,...campaign}):CampaignHistory=>({
    ...withScenarioOutputs(campaign),latestFullRun:outcome?interpretedOutcome(outcome,campaign):null,
  })),limit,row=>row.id);
}

export async function campaign(client:PoolClient, brandId:string, id:string) {
  return withScenarioOutputs(await one<Campaign>(client,`SELECT ${fields} FROM reissue_engine.campaigns WHERE brand_id=$1 AND id=$2`,[brandId,id]));
}

export async function saveCampaign(client:PoolClient, actor:string, brandId:string, existingId:string|null,
  productId:string|null, input:CampaignDraft) {
  await workspaceRole(client,brandId,['owner','editor']);
  const id=existingId ? (await campaign(client,brandId,existingId)).productId : productId;
  if (!id) throw new EngineError(400,'INVALID_INPUT','Specify a product for the campaign.');
  await lockProduct(client,brandId,id);
  const {variants}=await one<{variants:string[]}>(client,'SELECT variants FROM public.product_records WHERE id=$1',[id]);
  if (input.variants.some(variant=>!variants.includes(variant))) {
    throw new EngineError(400,'INVALID_INPUT','Campaign variants must come from the product.');
  }
  const terms=[input.title,input.opensAt,input.closesAt,input.currency,input.priceMinor,input.variants,input.productionRequirements];
  const row=existingId
    ? await one<Campaign>(client,`UPDATE reissue_engine.campaigns SET title=$3,opens_at=$4,closes_at=$5,currency=$6,
        price_minor=$7,variants=$8,production_requirements=$9 WHERE brand_id=$1 AND id=$2 AND status='draft'
        RETURNING ${fields}`,[brandId,existingId,...terms])
    : await one<Campaign>(client,`INSERT INTO reissue_engine.campaigns(brand_id,product_id,title,opens_at,closes_at,currency,
        price_minor,variants,production_requirements) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${fields}`,[brandId,id,...terms]);
  await audit(client,brandId,actor,existingId?'campaign.edited':'campaign.created',row.id);
  return row;
}
export async function changeCampaignState(client:PoolClient, actor:string, brandId:string, id:string,
  input:z.output<typeof engineSchemas.campaignDecision>) {
  await workspaceRole(client,brandId,input.status==='closed'&&input.decision==='produce'?['owner']:['owner','editor']);
  const initial=await campaign(client,brandId,id);
  await lockProduct(client,brandId,initial.productId);
  const current=await campaign(client,brandId,id);
  if (current.status===input.status) throw new EngineError(409,'CONFLICT','Choose a different campaign status.');
  const decision=input.status==='closed'?input.decision:null;
  let snapshot=null;
  const sampleSize=input.status==='closed' ? await verifiedSample(client,brandId,current.productId,id) : null;
  if (input.status==='closed'&&input.scenarios) {
    if (input.scenarios.currency!==current.currency) throw new EngineError(400,'INVALID_INPUT','Scenario currency must match the campaign.');
    const requests=input.scenarios.assumedRequests??sampleSize;
    if (requests===null) throw new EngineError(409,'INSUFFICIENT_SAMPLE','The observed sample is too small to report.');
    snapshot=productionScenarios(requests,input.scenarios,input.scenarios.assumedRequests===undefined?'observed':'assumed');
  }
  const row=await one<Campaign>(client,`UPDATE reissue_engine.campaigns SET status=$3,decision=$4,decision_reason=$5,
    scenario_snapshot=$6,closing_sample_size=$7,closed_at=CASE WHEN $3='closed' THEN now() END WHERE brand_id=$1 AND id=$2 RETURNING ${fields}`,
    [brandId,id,input.status,decision,input.reason,snapshot,sampleSize]);
  await audit(client,brandId,actor,'campaign.lifecycle',id,{from:current.status,to:input.status,decision,reason:input.reason});
  return row;
}

function interpretedOutcome(row:OutcomeRow, current:Campaign):CommercialOutcome {
  const netRevenueMinor=Number(row.netRevenueMinor);
  const campaignExpensesMinor=row.campaignExpensesMinor===null ? null : Number(row.campaignExpensesMinor);
  const snapshot=current.scenarioSnapshot;
  const base=snapshot?.base;
  const observedConversionBps=row.status==='independently_verified' && row.matchedRequests && row.matchedBuyers!==null
    ? Math.floor(row.matchedBuyers*10_000/row.matchedRequests) : null;
  // Older immutable snapshots contain the same assumptions and sales/outlay fields.
  const comparable=base&&row.coversFullRun&&row.status!=='rejected'&&snapshot.currency===row.currency;
  const plannedRevenueMinor=comparable ? base.estimatedSales*base.assumptions.sellingPriceMinor : null;
  const plannedExpenses=comparable
    ? base.manufacturingOutlayMinor+base.assumptions.fixedCostMinor+base.estimatedSales*base.assumptions.variableCostMinor : null;
  const reportedExpenses=row.coversAllCampaignCosts ? campaignExpensesMinor : null;
  return {
    ...row,netRevenueMinor,campaignExpensesMinor,observedConversionBps,
    sellThroughBps:row.unitsManufactured ? Math.floor(row.unitsSold*10_000/row.unitsManufactured) : null,
    conversionDifferenceBps:comparable&&observedConversionBps!==null&&snapshot.demandBasis.basis==='observed'&&
      snapshot.demandBasis.requests===row.matchedRequests&&current.closingSampleSize===row.matchedRequests
      ? observedConversionBps-base.assumptions.conversionBps : null,
    scenarioComparison:comparable ? {
      plannedSales:base.estimatedSales,
      plannedProduction:base.productionQuantity,
      salesDelta:row.unitsSold-base.estimatedSales,
      productionDelta:row.unitsManufactured-base.productionQuantity,
      plannedRevenueMinor,
      revenueDeltaMinor:plannedRevenueMinor===null ? null : netRevenueMinor-plannedRevenueMinor,
      expenseDeltaMinor:reportedExpenses!==null&&plannedExpenses!==null ? reportedExpenses-plannedExpenses : null,
      contributionDeltaMinor:reportedExpenses!==null
        ? netRevenueMinor-reportedExpenses-base.estimatedContributionMinor : null,
    } : null,
  };
}

export async function listOutcomes(client:PoolClient, brandId:string, id:string, query:EngineQuery) {
  const current=await campaign(client,brandId,id);
  const limit=query.limit??20;
  const {rows}=await client.query<OutcomeRow>(`SELECT ${outcomeFields} FROM reissue_engine.outcomes
    WHERE brand_id=$1 AND campaign_id=$2 AND ($3::uuid IS NULL OR id<$3) ORDER BY id DESC LIMIT $4`,
    [brandId,id,decodeCursor(query.cursor,engineSchemas.uuid),limit+1]);
  return page(rows.map(row=>interpretedOutcome(row,current)),limit,row=>row.id);
}
export async function fileOutcome(client:PoolClient, actor:string, brandId:string, id:string, input:z.output<typeof engineSchemas.outcome>) {
  await workspaceRole(client,brandId,['owner','editor']);
  const current=await campaign(client,brandId,id);
  const row=await one<OutcomeRow>(client,`INSERT INTO reissue_engine.outcomes(brand_id,campaign_id,period_start,period_end,covers_full_run,
    units_manufactured,units_sold,returns,net_revenue_minor,currency,source,matched_requests,matched_buyers,cohort_evidence,
    reported_by,campaign_expenses_minor,covers_all_campaign_costs)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING ${outcomeFields}`,[
      brandId,id,input.periodStart,input.periodEnd,input.coversFullRun,input.unitsManufactured,input.unitsSold,input.returns,input.netRevenueMinor,
      input.currency,input.source,input.matchedCohort?.requests??null,input.matchedCohort?.buyers??null,input.matchedCohort?.evidence??null,actor,input.campaignExpensesMinor,input.coversAllCampaignCosts,
    ]);
  await audit(client,brandId,actor,'outcome.reported',row.id,{campaignId:id,status:row.status});
  return interpretedOutcome(row,current);
}
export async function reviewOutcome(client:PoolClient, actor:string, brandId:string, id:string, outcomeId:string,
  input:z.output<typeof engineSchemas.outcomeReview>) {
  const {allowed}=await one<{allowed:boolean}>(client,`SELECT reissue_engine.is_admin() AND
    reissue_engine.member_role($1) IS NULL AS allowed`,[brandId]);
  if (!allowed) throw new EngineError(403,'FORBIDDEN','Independent administrator review is required.');
  const current=await campaign(client,brandId,id);
  const row=await one<OutcomeRow>(client,`UPDATE reissue_engine.outcomes SET status=$4,reviewed_by=$5,review_evidence=$6
    WHERE brand_id=$1 AND campaign_id=$2 AND id=$3 AND status='brand_reported' RETURNING ${outcomeFields}`,
    [brandId,id,outcomeId,input.status,actor,input.evidence]);
  await audit(client,brandId,actor,'outcome.reviewed',outcomeId,{campaignId:id,status:input.status});
  return interpretedOutcome(row,current);
}
