import { z } from 'zod';
import type { assessOpportunity, productionScenarios } from './feasibility';

const text = (max: number, min = 1) => z.string().trim().min(min).max(max);
const evidence = text(1200, 8);
const id = z.string().regex(/^[1-9]\d{0,18}$/).refine(value => value.length < 19 || value <= '9223372036854775807');
const slug = z.string().max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const uuid = z.uuid();
const currencies = new Set(Intl.supportedValuesOf('currency'));
const currency = z.string().regex(/^[A-Z]{3}$/).refine(code => currencies.has(code), 'Unknown currency');
const money = z.number().int().min(0).max(100_000_000);
const positiveMoney = money.min(1);
const quantity = z.number().int().min(0).max(10_000_000);
const tags = z.array(text(80)).max(30).refine(items => new Set(items).size === items.length, 'Duplicate values');
const optionalText = text(1200).nullable();
const channels = z.enum(['discover','archive','embedded']);
const feasibility = z.enum(['unknown','possible','confirmed','impossible']);
const eligibilityExclusion = z.enum(['permanent_exclusivity','unavailable_ip','unresolved_safety','manufacturing_impossible','unresolved_regulatory']);
const lifecycle = z.enum(['Draft','R1','R2','R3','R4','R5','RX']);
const scenario = z.strictObject({
  sellingPriceMinor: positiveMoney,
  manufacturingCostMinor: money,
  minimumOrderQuantity: quantity.min(1),
  fixedCostMinor: money,
  variableCostMinor: money,
  conversionBps: z.number().int().min(0).max(10_000),
});
const scenarioSet = z.strictObject({
  currency, conservative: scenario, base: scenario, optimistic: scenario, assumedRequests:quantity.optional(),
});
const workspace = z.strictObject({
  archiveEnabled: z.boolean(), archiveIntro: text(1200,0), accentHex: z.string().regex(/^#[0-9a-f]{6}$/i).nullable(),
});
const editorial = z.strictObject({
  name: text(160),
  slug,
  category: slug,
  description: text(3000, 8),
  history:text(5000).nullable().optional(),
  releaseDate:z.iso.date().refine(value=>Number(value.slice(0,4))>=1000&&Number(value.slice(0,4))<=2100).nullable().optional(),
  model: text(100).nullable().default(null),
  releaseYear: z.number().int().min(1000).max(2100).nullable().default(null),
  discontinuedYear: z.number().int().min(1000).max(2100).nullable().default(null),
  discontinuedConfirmed: z.boolean().default(false),
  discontinuationReason: optionalText.default(null),
  colours: tags.default([]), materials: tags.default([]), variants: tags.default([]), sizes: tags.default([]),
  specs: z.record(text(80),text(400)).refine(value => Object.keys(value).length <= 30).default({}),
  authorizedImageUrl: z.url({ protocol: /^https$/ }).max(1200).nullable().default(null),
  provenance: z.strictObject({
    kind: z.enum(['brand','licensed','historical']), reference: text(1200), rights: evidence, retrievedOn: z.iso.date(),
  }),
}).superRefine((value,context)=>{
  const exactYear=value.releaseDate ? Number(value.releaseDate.slice(0,4)) : null;
  if (exactYear!==null&&value.releaseYear!==null&&exactYear!==value.releaseYear) {
    context.addIssue({code:'custom',path:['releaseDate'],message:'Release date and release year must agree'});
  }
  const year=exactYear??value.releaseYear;
  if (year!==null&&value.discontinuedYear!==null&&year>value.discontinuedYear) {
    context.addIssue({code:'custom',path:['discontinuedYear'],message:'Discontinuation must follow release'});
  }
});
const campaignDraft = z.strictObject({
  title: text(120,2),
  opensAt: z.iso.datetime(), closesAt: z.iso.datetime(),
  currency, priceMinor: positiveMoney, variants: tags,
  productionRequirements: z.strictObject({
    minimumOrderQuantity: quantity.min(1).optional(),
    manufacturingCostMinor: money.optional(), fixedCostMinor: money.optional(), variableCostMinor: money.optional(),
    notes: text(1200,0).default(''),
  }),
}).refine(value => Date.parse(value.opensAt) < Date.parse(value.closesAt), {path:['closesAt'],message:'Close time must follow open time'});
const publication = z.strictObject({
  archive: z.boolean(), discover: z.boolean(), embedded: z.boolean(), evidence: evidence.nullable(),
}).refine(value => !(value.archive || value.discover || value.embedded) || value.evidence !== null);
const demandPreferences = {
  willingnessMinor: money.optional(), currency: currency.optional(), variant: text(80).optional(),
  purchaseIntent: z.enum(['considering','likely','very_likely']).optional(),
};
const hasPairedPrice = (value:{currency?:string;willingnessMinor?:number}) =>
  (value.currency === undefined) === (value.willingnessMinor === undefined);
const demand = z.strictObject({
  source: channels, brandSlug: slug.optional(), campaignId: uuid.optional(),
  ...demandPreferences,
}).refine(value => (value.source === 'discover') === (value.brandSlug === undefined), {path:['brandSlug'],message:'Archive and embedded sources require the brand slug'})
  .refine(hasPairedPrice, {path:['currency'],message:'Currency and price must be paired'});
const outcome = z.strictObject({
  periodStart: z.iso.date(), periodEnd: z.iso.date(), coversFullRun:z.boolean().default(false),
  unitsManufactured: quantity, unitsSold: quantity, returns: quantity.nullable().default(null),
  netRevenueMinor: z.number().int().min(0).max(1_000_000_000_000_000), currency, source: evidence,
  campaignExpensesMinor:z.number().int().min(0).max(1_000_000_000_000_000).nullable().default(null),
  coversAllCampaignCosts:z.boolean().default(false),
  matchedCohort: z.strictObject({requests:quantity.min(5),buyers:quantity,evidence}).nullable().default(null),
}).refine(value => value.periodStart <= value.periodEnd && value.unitsSold <= value.unitsManufactured &&
  (value.returns === null || value.returns <= value.unitsSold) &&
  (!value.coversAllCampaignCosts || value.campaignExpensesMinor!==null) &&
  (!value.matchedCohort || value.matchedCohort.buyers <= Math.min(value.unitsSold,value.matchedCohort.requests)));

export const engineSchemas = {
  id, slug, uuid, channels, currency, scenario, scenarioSet,
  workspace,
  workspaceProvision: z.strictObject({ brandId:id, ownerEmail:z.email().trim().toLowerCase().max(254).optional() }),
  invitation: z.strictObject({ email:z.email().trim().toLowerCase().max(254), role:z.enum(['editor','analyst']) }),
  invitationAccept: z.strictObject({ token:z.string().regex(/^[A-Za-z0-9_-]{43}$/) }),
  editorial,
  lifecycleDecision: z.strictObject({
    status:lifecycle, reason:evidence, feasibility,
    exclusions:z.array(eligibilityExclusion).max(4).refine(values => new Set(values).size === values.length),
  }),
  publication,
  demand,
  demandCorrection:z.strictObject(demandPreferences).refine(hasPairedPrice,{path:['currency'],message:'Currency and price must be paired'}),
  campaignCreate: z.strictObject({productId:id, ...campaignDraft.shape}).refine(value => Date.parse(value.opensAt)<Date.parse(value.closesAt)),
  campaignDraft,
  campaignDecision: z.discriminatedUnion('status',[
    z.strictObject({status:z.enum(['active','paused']),reason:evidence}),
    z.strictObject({status:z.literal('closed'),decision:z.enum(['produce','defer','decline']),reason:evidence,scenarios:scenarioSet.optional()}),
  ]),
  outcome,
  outcomeReview: z.strictObject({status:z.enum(['independently_verified','rejected']),evidence}),
  query: z.strictObject({
    limit:z.string().regex(/^\d{1,2}$/).transform(Number).pipe(z.number().int().min(1).max(50)).optional(),
    cursor:z.string().regex(/^[A-Za-z0-9_-]{1,140}$/).optional(),
    q:text(100).optional(),
    source:channels.optional(),
    campaignId:uuid.optional(),
    productId:id.optional(),
    brandSlug:slug.optional(),
    format:z.enum(['json','csv']).optional(),
  }),
};

export type EngineInputs = { [K in keyof typeof engineSchemas]: z.input<(typeof engineSchemas)[K]> };
export type EngineQuery = z.output<typeof engineSchemas.query>;
export type Scenario = z.output<typeof scenario>;
export type ScenarioSet = z.output<typeof scenarioSet>;
export type Role = 'owner' | 'editor' | 'analyst';
export type Lifecycle = z.output<typeof lifecycle>;
export type PublicProduct = {
  id:string; slug:string; name:string; description:string; brandId:string; brandSlug:string; brandName:string;
  category:string; releaseYear:number|null; releaseDate:string|null; history:string|null; colours:string[]; materials:string[]; variants:string[]; sizes:string[];
  authorizedImageUrl:string|null; lifecycle:Lifecycle; archive:boolean; discover:boolean; embedded:boolean;
};
export type PublicCampaign = {
  id:string; productId:string; title:string; opensAt:string; closesAt:string; currency:string; priceMinor:number; variants:string[];
};
export type PriceBand = {currency:string;lower_minor:number;count:number};
export type TrendBucket = {period:string;count:number};
export type DemandIntelligence = {
  sampleSize:number|null; recent30Days:number|null; previous30Days:number|null;
  sources:{ source:z.output<typeof channels>; count:number }[];
  prices:PriceBand[];
  priceSpecificIntent:PriceBand[];
  origins:{origin:'brand'|'reissue';count:number}[];
  growthRateBps:number|null;
  trendSeries:Record<'daily'|'weekly'|'monthly',TrendBucket[]>;
  variants:{ variant:string; count:number }[];
  purchaseIntent:{ purchase_intent:string; count:number }[];
  trends:{ week:string; count:number }[];
  confidence:'empty'|'suppressed'|'limited'|'observational';
};
export type ApiPage<T> = { items:T[]; nextCursor:string|null };
export type ApiResult<T> = {data:T} | {error:{code:string;message:string}};

export type Workspace = {
  id:string; name:string; slug:string; archiveEnabled:boolean; archiveIntro:string; accentHex:string|null; role:Role|null;
};
export type WorkspaceOverview = Workspace & { catalogueCount:number; activeCampaignCount:number };
export type PublicArchive = {
  brand:{id:string;slug:string;name:string;intro:string;accentHex:string|null};
  products:ApiPage<PublicProduct>;
};
export type PublicProductDetail = { product:PublicProduct; campaign:PublicCampaign|null; acceptingDemand:boolean };
export type ProductDetails = z.output<typeof editorial> & {
  releaseDate:string|null; history:string|null;
  id:string; brandId:string; lifecycle:Lifecycle; feasibility:z.output<typeof feasibility>;
  exclusions:z.output<typeof eligibilityExclusion>[]; decisionReason:string|null;
  publication:z.output<typeof publication> & {publishedAt:string|null};
};
export type DemandSignal = {
  productId:string; campaignId:string|null; source:z.output<typeof channels>; brandSlug:string|null;
  willingnessMinor:number|null; currency:string|null; variant:string|null; purchaseIntent:'considering'|'likely'|'very_likely'|null;
  createdAt:string;
};
export type Campaign = z.output<typeof campaignDraft> & {
  id:string; brandId:string; productId:string; status:'draft'|'active'|'paused'|'closed';
  decision:'produce'|'decline'|'defer'|null; decisionReason:string|null; closedAt:string|null; createdAt:string;
  closingSampleSize:number|null; scenarioSnapshot:ReturnType<typeof productionScenarios>|null;
};
export type CommercialOutcome = {
  id:string; campaignId:string; periodStart:string; periodEnd:string; coversFullRun:boolean; unitsManufactured:number; unitsSold:number;
  returns:number|null; netRevenueMinor:number; currency:string; source:string; matchedRequests:number|null; matchedBuyers:number|null;
  cohortEvidence:string|null; campaignExpensesMinor:number|null; coversAllCampaignCosts:boolean; status:'brand_reported'|'independently_verified'|'rejected'; reviewEvidence:string|null; createdAt:string;
  sellThroughBps:number|null; observedConversionBps:number|null;
  conversionDifferenceBps:number|null;
  scenarioComparison:{
    plannedSales:number;plannedProduction:number;salesDelta:number;productionDelta:number;
    plannedRevenueMinor:number|null;revenueDeltaMinor:number|null;expenseDeltaMinor:number|null;contributionDeltaMinor:number|null;
  }|null;
};
export type CampaignHistory = Campaign & {latestFullRun:CommercialOutcome|null};
export type RankedProduct = {productId:string;name:string;lifecycle:Lifecycle;verifiedRequests:number|null};
export type WorkspaceIntelligence = {brandId:string;demand:DemandIntelligence;popularity:ApiPage<RankedProduct>};
export type ProductIntelligence = {
  productId:string; campaignId:string|null; proposedCampaignId:string|null; demand:DemandIntelligence;
  opportunity:ReturnType<typeof assessOpportunity>; evidenceTypes:Record<'passiveInterest'|'verifiedRequests'|'statedPurchaseIntent'|'actualPurchases',string>;
};
export type DemandExportRow = {
  productId:string; name:string; lifecycle:Lifecycle; verifiedRequests:number|null; confidence:DemandIntelligence['confidence'];
};
export type WorkspaceInvitation = {id:string;role:'editor'|'analyst';status:'pending'|'accepted'|'revoked';expiresAt:string};
export type WorkspaceMember = {id:string;role:Role;createdAt:string};
export type WorkspaceAuditEvent = {
  id:string; actorId:string|null; action:string; target:string; createdAt:string; details:Record<string,unknown>;
};
