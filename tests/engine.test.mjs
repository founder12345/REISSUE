import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineSchemas } from '../lib/engine/contracts.ts';
import { assessOpportunity, calculateScenario, productionScenarios } from '../lib/engine/feasibility.ts';

const base={
  sellingPriceMinor:8000,manufacturingCostMinor:4000,minimumOrderQuantity:50,
  fixedCostMinor:10000,variableCostMinor:1000,conversionBps:3250,
};
test('scenario calculates production, margin, break-even and committed inventory in minor units',()=>{
  const result=calculateScenario(101,base);
  assert.equal(result.estimatedSales,32);
  assert.equal(result.productionQuantity,50);
  assert.equal(result.unsoldQuantity,18);
  assert.equal(result.unsoldInventoryExposureMinor,72000);
  assert.equal(result.estimatedContributionMinor,14000);
  assert.equal(result.breakEvenQuantity,30);
  assert.equal(result.breakEvenWithinProduction,true);
  assert.equal(calculateScenario(500,base).productionQuantity,162);
  assert.equal(calculateScenario(10_000_000,{...base,manufacturingCostMinor:100_000_000,conversionBps:10_000}).manufacturingOutlayMinor,1_000_000_000_000_000);
});
test('scenario safeguards zero contribution, unreachable break-even and invalid requests',()=>{
  assert.equal(calculateScenario(0,base).estimatedContributionMinor,-210000);
  assert.equal(calculateScenario(0,{...base,manufacturingCostMinor:0,fixedCostMinor:0}).breakEvenQuantity,0);
  assert.equal(calculateScenario(20,{...base,sellingPriceMinor:1000}).breakEvenQuantity,null);
  assert.equal(calculateScenario(20,{...base,variableCostMinor:7999}).breakEvenWithinProduction,false);
  assert.throws(()=>calculateScenario(-1,base),RangeError);
  const variants={conservative:base,base,optimistic:base};
  assert.equal(engineSchemas.scenarioSet.safeParse({currency:'ZZZ',...variants}).success,false);
  assert.equal(engineSchemas.scenarioSet.safeParse({currency:'EUR',...variants,base:{...base,fixedCostMinor:-1}}).success,false);
  assert.equal(engineSchemas.scenarioSet.safeParse({currency:'EUR',...variants,base:{...base,conversionBps:10_001}}).success,false);
  assert.deepEqual(productionScenarios(50,{currency:'EUR',...variants},'assumed').demandBasis,{requests:50,basis:'assumed'});
});
const observed={
  sampleSize:40,confidence:'observational',recent30Days:25,previous30Days:15,prices:[
    {currency:'EUR',lower_minor:5000,count:15},{currency:'USD',lower_minor:5000,count:20},
  ],
  priceSpecificIntent:[{currency:'EUR',lower_minor:5000,count:15}],
};
const proposed={priceMinor:5000,currency:'EUR',minimumOrderQuantity:5,manufacturingCostMinor:2000,fixedCostMinor:0,variableCostMinor:500};

test('opportunity version 2 excludes ineligible products and withholds scores for missing essential evidence',()=>{
  const missing=assessOpportunity({demand:observed,lifecycle:'R2',feasibility:'unknown',exclusions:[],proposed});
  assert.equal(missing.components.feasibility,0);
  assert.equal(missing.confidence,'limited');
  assert.equal(missing.score,null);
  assert.equal(missing.assumptions.projectedProduction,null);
  assert.equal(missing.nextValidationAction,'confirm_manufacturing_feasibility');
  assert.equal(assessOpportunity({demand:observed,lifecycle:'R2',feasibility:'confirmed',exclusions:[]}).score,null);
  assert.equal(assessOpportunity({demand:observed,lifecycle:'RX',feasibility:'impossible',exclusions:['unresolved_safety'],proposed}).score,null);
  assert.equal(assessOpportunity({demand:{...observed,sampleSize:0},lifecycle:'R1',feasibility:'unknown',exclusions:[]}).score,null);
});

test('opportunity respects price and currency, has bounded components, and improves with confirmed feasibility',()=>{
  const input={demand:observed,lifecycle:'R2',exclusions:[],proposed};
  const possible=assessOpportunity({...input,feasibility:'possible'});
  const confirmed=assessOpportunity({...input,feasibility:'confirmed'});
  assert.equal(confirmed.methodVersion,'2.0');
  assert.equal(confirmed.dataCompleteness,'complete');
  assert.equal(confirmed.assumptions.projectedProduction.estimatedSales,3);
  assert.equal(confirmed.components.priceInterest,9.375);
  assert.equal(confirmed.score-possible.score,10);
  assert.equal(assessOpportunity({...input,feasibility:'confirmed',proposed:{...proposed,currency:'USD'}}).score,null);
  const ceiling=assessOpportunity({...input,demand:{
    ...observed,sampleSize:100,recent30Days:100,previous30Days:0,priceSpecificIntent:[{currency:'EUR',lower_minor:5000,count:100}],
  },feasibility:'confirmed',proposed:{...proposed,manufacturingCostMinor:0,variableCostMinor:0}});
  assert.equal(ceiling.score,100);
});

test('scenario returns exact revenue, variable costs and MOQ coverage for zero and full conversion',()=>{
  const zero=calculateScenario(50,{...base,conversionBps:0});
  assert.equal(zero.estimatedRevenueMinor,0);
  assert.equal(zero.minimumOrderCoverageBps,0);
  assert.equal(zero.productionQuantity,50);
  const full=calculateScenario(101,{...base,conversionBps:10_000,sellingPriceMinor:901,variableCostMinor:111});
  assert.equal(full.estimatedSales,101);
  assert.equal(full.estimatedRevenueMinor,91001);
  assert.equal(full.estimatedVariableExpensesMinor,11211);
  assert.equal(full.estimatedTotalExpensesMinor,425211);
  assert.equal(full.minimumOrderCoverageBps,20200);
  assert.equal(full.breakEvenWithinProduction,false);
  assert.throws(()=>calculateScenario(10,{...base,conversionBps:10_001}),RangeError);
  assert.throws(()=>calculateScenario(10,{...base,manufacturingCostMinor:-1}),RangeError);
  assert.throws(()=>calculateScenario(10,{...base,minimumOrderQuantity:0}),RangeError);
  assert.throws(()=>calculateScenario(10,{...base,sellingPriceMinor:0.1}),RangeError);
});

test('contract validates campaign currencies, attribution and JSON scalar bounds',()=>{
  assert.equal(engineSchemas.id.safeParse('9223372036854775808').success,false);
  assert.equal(engineSchemas.demand.safeParse({source:'archive'}).success,false);
  assert.equal(engineSchemas.demand.safeParse({source:'discover',willingnessMinor:1000}).success,false);
  assert.equal(engineSchemas.demand.safeParse({source:'discover',currency:'EUR',willingnessMinor:1000.5}).success,false);
  assert.equal(engineSchemas.demand.safeParse({source:'discover',currency:'JPY',willingnessMinor:0}).success,true);
  assert.equal(engineSchemas.query.safeParse({limit:'0'}).success,false);
  assert.equal(engineSchemas.query.safeParse({limit:'50'}).success,true);
});
