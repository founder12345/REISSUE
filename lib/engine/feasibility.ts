import type { DemandIntelligence, Scenario, ScenarioSet } from './contracts.ts';

export function calculateScenario(requests: number, assumption: Scenario) {
  if (!Number.isSafeInteger(requests) || requests < 0 || requests > 10_000_000) {
    throw new RangeError('Observed requests must be a whole number between zero and ten million.');
  }
  const { sellingPriceMinor, manufacturingCostMinor, minimumOrderQuantity, fixedCostMinor, variableCostMinor, conversionBps } = assumption;
  const money=[sellingPriceMinor,manufacturingCostMinor,fixedCostMinor,variableCostMinor];
  if (money.some(value=>!Number.isSafeInteger(value)||value<0||value>100_000_000)||sellingPriceMinor===0||
    !Number.isSafeInteger(minimumOrderQuantity)||minimumOrderQuantity<1||minimumOrderQuantity>10_000_000||
    !Number.isSafeInteger(conversionBps)||conversionBps<0||conversionBps>10_000) {
    throw new RangeError('Invalid production assumptions.');
  }
  const estimatedSales = Math.floor(requests * conversionBps / 10_000);
  const productionQuantity = Math.max(minimumOrderQuantity, estimatedSales);
  const unsoldQuantity = productionQuantity - estimatedSales;
  const estimatedRevenueMinor = estimatedSales * sellingPriceMinor;
  const manufacturingOutlayMinor = productionQuantity * manufacturingCostMinor;
  const estimatedVariableExpensesMinor = estimatedSales * variableCostMinor;
  const netPerSale = sellingPriceMinor - variableCostMinor;
  const batchOutlayMinor = manufacturingOutlayMinor + fixedCostMinor;
  const estimatedTotalExpensesMinor = batchOutlayMinor + estimatedVariableExpensesMinor;
  const estimatedContributionMinor = estimatedRevenueMinor - estimatedTotalExpensesMinor;
  const breakEvenQuantity = batchOutlayMinor === 0 && netPerSale >= 0 ? 0
    : netPerSale > 0 ? Math.ceil(batchOutlayMinor / netPerSale) : null;

  return {
    assumptions:assumption, estimatedSales, productionQuantity, unsoldQuantity, estimatedRevenueMinor,
    unsoldInventoryExposureMinor:unsoldQuantity * manufacturingCostMinor, manufacturingOutlayMinor,
    estimatedVariableExpensesMinor, estimatedTotalExpensesMinor, estimatedContributionMinor, breakEvenQuantity,
    minimumOrderCoverageBps:Math.floor(estimatedSales * 10_000 / minimumOrderQuantity),
    breakEvenWithinProduction:breakEvenQuantity !== null && breakEvenQuantity <= productionQuantity,
  };
}

export function productionScenarios(requests: number, scenarios: ScenarioSet, basis: 'observed' | 'assumed') {
  return {
    currency:scenarios.currency, demandBasis:{requests,basis},
    conservative:calculateScenario(requests,scenarios.conservative), base:calculateScenario(requests,scenarios.base),
    optimistic:calculateScenario(requests,scenarios.optimistic),
  };
}

type OpportunityComponent='verifiedDemand'|'momentum'|'priceInterest'|'feasibility'|'contribution';
type OpportunityMethod = {
  version:string;
  targets:{verifiedRequests:number;momentum:number;contributionMargin:number};
  conversionBps:number;
  weights:Record<OpportunityComponent,number>;
};
export const opportunityMethod:OpportunityMethod = {
  version:'2.0',
  targets:{ verifiedRequests:100, momentum:50, contributionMargin:0.2 },
  conversionBps:2500,
  weights:{ verifiedDemand:30, priceInterest:25, feasibility:20, contribution:15, momentum:10 },
};

const cap=(ratio:number)=>Math.min(Math.max(ratio,0),1);
export function assessOpportunity(input: {
  demand: DemandIntelligence; lifecycle:string; exclusions:string[]; feasibility:string;
  proposed?: { currency:string; priceMinor:number; minimumOrderQuantity?:number; manufacturingCostMinor?:number;
    fixedCostMinor?:number; variableCostMinor?:number };
  method?: OpportunityMethod;
}) {
  const { demand, lifecycle, exclusions, feasibility, proposed, method = opportunityMethod } = input;
  const eligible = lifecycle !== 'Draft' && lifecycle !== 'RX' && !exclusions.length && feasibility !== 'impossible';
  const requests = demand.sampleSize ?? 0;
  const qualifyingBands = proposed ? demand.priceSpecificIntent.filter(bin=>
    bin.currency===proposed.currency && bin.lower_minor>=proposed.priceMinor) : [];
  const supportedPriceRequests = qualifyingBands.length ? qualifyingBands.reduce((sum,bin)=>sum+bin.count,0) : null;
  const knownFeasibility = feasibility==='confirmed' || feasibility==='possible';
  const {minimumOrderQuantity,manufacturingCostMinor,fixedCostMinor,variableCostMinor}=proposed??{};
  const knownCosts=minimumOrderQuantity!==undefined&&manufacturingCostMinor!==undefined&&
    fixedCostMinor!==undefined&&variableCostMinor!==undefined;
  const {recent30Days,previous30Days}=demand;
  const comparableWindows=recent30Days===null||previous30Days===null ? null : recent30Days-previous30Days;
  const missingInformation=[
    ...(requests<5?['verified_demand']:[]),
    ...(!proposed?['proposed_terms']:[]),
    ...(supportedPriceRequests===null?['price_specific_purchase_intent']:[]),
    ...(!knownFeasibility?['manufacturing_feasibility']:[]),
    ...(!knownCosts?['cost_and_minimum_order_assumptions']:[]),
    ...(comparableWindows===null?['comparable_demand_windows']:[]),
  ];
  const projectedProduction=eligible&&proposed&&knownFeasibility&&knownCosts&&supportedPriceRequests!==null
    ? calculateScenario(supportedPriceRequests,{
      sellingPriceMinor:proposed.priceMinor, minimumOrderQuantity, manufacturingCostMinor, fixedCostMinor,
      variableCostMinor, conversionBps:method.conversionBps,
    }) : null;
  const weights=method.weights;
  const margin=projectedProduction?.estimatedRevenueMinor
    ? projectedProduction.estimatedContributionMinor/projectedProduction.estimatedRevenueMinor : 0;
  const components={
    verifiedDemand:weights.verifiedDemand*cap(requests/method.targets.verifiedRequests),
    priceInterest:requests&&supportedPriceRequests ? weights.priceInterest*cap(supportedPriceRequests/requests) : 0,
    feasibility:feasibility==='confirmed' ? weights.feasibility : feasibility==='possible' ? weights.feasibility/2 : 0,
    contribution:weights.contribution*cap(margin/method.targets.contributionMargin),
    momentum:comparableWindows===null ? 0 : weights.momentum*cap(comparableWindows/method.targets.momentum),
    // Preserve the v1 response field. Minimum order coverage is now an assumption output.
    minimumOrderCoverage:0,
  };
  const essentials=eligible&&requests>=5&&projectedProduction!==null;
  const confidence=essentials&&comparableWindows!==null&&feasibility==='confirmed'&&demand.confidence==='observational' ? 'observational' : 'limited';
  const nextValidationAction=!eligible ? 'review_eligibility'
    : requests<5 ? 'collect_verified_requests'
    : !proposed ? 'record_proposed_terms'
    : supportedPriceRequests===null ? 'validate_purchase_intent_at_price'
    : feasibility!=='confirmed' ? 'confirm_manufacturing_feasibility'
    : !knownCosts ? 'confirm_costs_and_minimum_order'
    : comparableWindows===null ? 'compare_complete_demand_periods' : 'review_scenarios_with_brand';
  return {
    methodVersion:method.version, eligible, exclusions, feasibility, components,
    score:essentials ? Math.round(cap(Object.values(components).reduce((sum,n)=>sum+n,0)/100)*100) : null,
    assumptions:{ method, proposed:proposed??null, priceCohortIsLowerBound:true, modeledConversionBps:method.conversionBps, projectedProduction },
    dataCompleteness:missingInformation.length ? 'incomplete' : 'complete',
    evidenceQuality:{demand:demand.confidence,feasibility,priceIntent:'stated',commercial:'modeled'},
    missingInformation, nextValidationAction, confidence,
    interpretation:'Heuristic for prioritization. Demand and scenarios are estimates of interest and contribution.',
  };
}
