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
test('opportunity preserves exclusions and treats missing commercial inputs as missing evidence',()=>{
  const demand={sampleSize:40,confidence:'observational',recent30Days:25,previous30Days:15,prices:[
    {currency:'EUR',lower_minor:5000,count:15},{currency:'USD',lower_minor:5000,count:20},
  ]};
  const proposed={priceMinor:5000,currency:'EUR',minimumOrderQuantity:5,manufacturingCostMinor:2000,fixedCostMinor:0,variableCostMinor:500};
  const result=assessOpportunity({demand,lifecycle:'R2',feasibility:'unknown',exclusions:[],proposed});
  assert.equal(result.components.feasibility,0);
  assert.equal(result.confidence,'limited');
  assert.equal(result.assumptions.projectedProduction.estimatedSales,3);
  assert.equal(assessOpportunity({demand,lifecycle:'R2',feasibility:'confirmed',exclusions:[]}).assumptions.projectedProduction,null);
  assert.equal(assessOpportunity({demand,lifecycle:'RX',feasibility:'impossible',exclusions:['unresolved_safety'],proposed}).score,null);
  assert.equal(assessOpportunity({demand:{...demand,sampleSize:0},lifecycle:'R1',feasibility:'unknown',exclusions:[]}).score,null);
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
