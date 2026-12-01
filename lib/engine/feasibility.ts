import type { DemandIntelligence, Scenario, ScenarioSet } from './contracts.ts';

export function calculateScenario(requests: number, assumption: Scenario) {
  if (!Number.isSafeInteger(requests) || requests < 0 || requests > 10_000_000) {
    throw new RangeError('Observed requests must be a whole number between zero and ten million.');
  }
  const { sellingPriceMinor, manufacturingCostMinor, minimumOrderQuantity, fixedCostMinor, variableCostMinor, conversionBps } = assumption;
  const estimatedSales = Math.floor(requests * conversionBps / 10_000);
  const productionQuantity = Math.max(minimumOrderQuantity, estimatedSales);
  const unsoldQuantity = productionQuantity - estimatedSales;
  const manufacturingOutlayMinor = productionQuantity * manufacturingCostMinor;
  const netPerSale = sellingPriceMinor - variableCostMinor;
  const outlayMinor = manufacturingOutlayMinor + fixedCostMinor;
  const estimatedContributionMinor = (estimatedSales * netPerSale) - outlayMinor;
  const breakEvenQuantity = outlayMinor === 0 && netPerSale >= 0 ? 0
    : netPerSale > 0 ? Math.ceil(outlayMinor / netPerSale) : null;

  return {
    assumptions:assumption, estimatedSales, productionQuantity, unsoldQuantity,
    unsoldInventoryExposureMinor:unsoldQuantity * manufacturingCostMinor, manufacturingOutlayMinor,
    estimatedContributionMinor, breakEvenQuantity,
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

type OpportunityMethod = {
  version:string;
  targets:{verifiedRequests:number;momentum:number};
  weights:Record<'verifiedDemand'|'momentum'|'priceInterest'|'feasibility'|'minimumOrderCoverage'|'contribution',number>;
};

export const opportunityMethod:OpportunityMethod = {
  version:'1.0',
  targets:{ verifiedRequests:100, momentum:50 },
  weights:{ verifiedDemand:35, momentum:15, priceInterest:15, feasibility:15, minimumOrderCoverage:10, contribution:10 },
};

export function assessOpportunity(input: {
  demand: DemandIntelligence; lifecycle:string; exclusions:string[]; feasibility:string;
  proposed?: { currency:string; priceMinor:number; minimumOrderQuantity?:number; manufacturingCostMinor?:number;
    fixedCostMinor?:number; variableCostMinor?:number };
  method?: OpportunityMethod;
}) {
  const { demand, lifecycle, exclusions, feasibility, proposed, method = opportunityMethod } = input;
  const eligible = lifecycle !== 'Draft' && lifecycle !== 'RX' && !exclusions.length && feasibility !== 'impossible';
  const requests = demand.sampleSize ?? 0;
  const supportedPriceRequests = proposed
    ? demand.prices.filter(bin => bin.currency === proposed.currency && bin.lower_minor >= proposed.priceMinor)
      .reduce((sum, bin) => sum + bin.count, 0)
    : null;
  const projectedProduction = proposed && proposed.minimumOrderQuantity !== undefined && proposed.manufacturingCostMinor !== undefined
    && proposed.fixedCostMinor !== undefined && proposed.variableCostMinor !== undefined && supportedPriceRequests !== null
    ? calculateScenario(supportedPriceRequests, {
      sellingPriceMinor:proposed.priceMinor, minimumOrderQuantity:proposed.minimumOrderQuantity,
      manufacturingCostMinor:proposed.manufacturingCostMinor, fixedCostMinor:proposed.fixedCostMinor,
      variableCostMinor:proposed.variableCostMinor, conversionBps:2500,
    }) : null;
  const weights = method.weights;
  const components = {
    verifiedDemand:weights.verifiedDemand*Math.min(requests/method.targets.verifiedRequests,1),
    momentum:demand.recent30Days === null || demand.previous30Days === null ? 0 : weights.momentum *
      Math.min(Math.max(demand.recent30Days-demand.previous30Days,0)/method.targets.momentum,1),
    priceInterest:requests && supportedPriceRequests ? weights.priceInterest*supportedPriceRequests/requests : 0,
    feasibility:feasibility === 'confirmed' ? weights.feasibility : feasibility === 'possible' ? weights.feasibility/2 : 0,
    minimumOrderCoverage:projectedProduction ? weights.minimumOrderCoverage *
      Math.min(projectedProduction.estimatedSales / projectedProduction.assumptions.minimumOrderQuantity,1) : 0,
    contribution:projectedProduction && projectedProduction.estimatedContributionMinor > 0 ? weights.contribution : 0,
  };
  return {
    methodVersion:method.version, eligible, exclusions, feasibility, components,
    score:eligible && requests>=5 ? Math.round(Object.values(components).reduce((sum,n) => sum+n,0)) : null,
    assumptions:{ method, proposed:proposed??null, priceCohortIsLowerBound:true, modeledConversionBps:2500, projectedProduction },
    confidence:feasibility==='unknown' || projectedProduction===null || demand.confidence!=='observational' ? 'limited' : 'observational',
    interpretation:'Heuristic for prioritization. Demand and scenarios are estimates of interest and contribution.',
  };
}
