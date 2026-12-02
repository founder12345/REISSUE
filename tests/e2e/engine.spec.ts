import { expect, test, type APIRequestContext } from '@playwright/test';
import { Pool } from 'pg';
import { action, origin, password, register } from './helpers';
import { type EngineInputs, type ApiPage, type DemandIntelligence, type WorkspaceIntelligence, type CampaignHistory, type Lifecycle, type PublicProduct } from '../../lib/engine/contracts';

type Product={id:string;slug:string;lifecycle:Lifecycle};
type Campaign={id:string;status:string};
type Outcome={id:string;status:string;observedConversionBps:number|null;sellThroughBps:number;scenarioComparison:{salesDelta:number}};
const status=(response:{status:()=>number})=>response.status();
const root='/api/v1';
const headers={origin};
const assumptions={
  sellingPriceMinor:8000,manufacturingCostMinor:4000,minimumOrderQuantity:10,
  fixedCostMinor:10000,variableCostMinor:1000,conversionBps:3000,
};
const scenarios={currency:'EUR',conservative:{...assumptions,conversionBps:1000},base:assumptions,optimistic:{...assumptions,conversionBps:5000}};

async function data<T>(response:Awaited<ReturnType<APIRequestContext['get']>>, expected=200):Promise<T> {
  const value=await response.json() as {data:T};
  expect(response.status(),JSON.stringify(value)).toBe(expected);
  expect(value).toHaveProperty('data');
  return value.data;
}

test('Engine workspace, verified demand, isolation, commercial outcome and account erasure',async({playwright,request})=>{
  test.skip(!process.env.ENGINE_DATABASE_URL,'Set the restricted Engine test database URL');
  test.setTimeout(110_000);
  const fixture=new Pool({connectionString:process.env.DATABASE_URL});
  const restricted=new Pool({connectionString:process.env.ENGINE_DATABASE_URL});
  const contexts:APIRequestContext[]=[];
  const prefix='eng'+Date.now().toString(36);
  async function account(name:string) {
    const client=await playwright.request.newContext({baseURL:origin});
    contexts.push(client);
    const email=prefix+name+'@example.test';
    await register(client,email,'Synthetic '+name);
    const {rows:[row]}=await fixture.query<{id:string}>('SELECT id FROM profiles WHERE email=$1',[email]);
    return {client,email,id:row.id};
  }
  async function direct<T>(actor:string, fn:(client:import('pg').PoolClient)=>Promise<T>) {
    const client=await restricted.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('reissue.actor',$1,true)",[actor]);
      return await fn(client);
    } finally { await client.query('ROLLBACK'); client.release(); }
  }

  try {
    const [admin,owner,other,analyst,consumer,consumer2,consumer3,consumer4,consumer5,editor]=await Promise.all(
      ['admin','owner','other','analyst','one','two','three','four','five','editor'].map(account));
    await fixture.query("UPDATE profiles SET role='admin' WHERE id=$1",[admin.id]);
    const brandSlug=prefix+'-atelier';
    const {rows:[brand,second]}=await fixture.query<{id:string}>(`INSERT INTO brands(slug,name) VALUES($1,$2),($3,$4) RETURNING id`,
      [brandSlug,'Synthetic '+brandSlug,prefix+'-other','Synthetic '+prefix+' Other']);
    const workspace=root+'/workspaces/'+brand.id;
    const foreign=root+'/workspaces/'+second.id;

    expect(status(await request.get(root+'/workspaces'))).toBe(401);
    expect(status(await owner.client.post(root+'/workspaces',{headers,data:{brandId:brand.id,ownerEmail:owner.email}}))).toBe(403);
    await data(await admin.client.post(root+'/workspaces',{headers,data:{brandId:brand.id,ownerEmail:owner.email}}),201);
    expect(status(await other.client.post(root+'/workspaces',{headers,data:{brandId:second.id}}))).toBe(403);
    await fixture.query('INSERT INTO brand_members(brand_id,user_id) VALUES($1,$2)',[second.id,other.id]);
    await data(await other.client.post(root+'/workspaces',{headers,data:{brandId:second.id}}),201);
    expect(status(await other.client.post(root+'/workspaces',{headers,data:{brandId:second.id}}))).toBe(409);
    const expired=await account('expired');
    const {rows:[session]}=await fixture.query<{token_hash:string}>('SELECT token_hash FROM sessions WHERE user_id=$1',[expired.id]);
    expect(session.token_hash).toMatch(/^[a-f0-9]{64}$/);
    const cookies=(await expired.client.storageState()).cookies;
    expect(cookies.find(c=>c.name==='reissue_session')?.httpOnly).toBe(true);
    await fixture.query("UPDATE sessions SET expires_at=now()-interval '1 minute' WHERE user_id=$1",[expired.id]);
    expect(status(await expired.client.get(root+'/demand'))).toBe(401);

    await data(await owner.client.patch(workspace,{headers,data:{archiveEnabled:true,archiveIntro:'Synthetic product archive',accentHex:'#204060'}}));
    expect(status(await other.client.get(workspace))).toBe(404);
    expect(status(await owner.client.get(foreign))).toBe(404);
    const invite=await data<{token:string;id:string}>(await owner.client.post(workspace+'/invitations',{headers,data:{email:analyst.email,role:'analyst'}}),201);
    expect(status(await other.client.post(root+'/invitations/accept',{headers,data:{token:invite.token}}))).toBe(404);
    await data(await analyst.client.post(root+'/invitations/accept',{headers,data:{token:invite.token}}));
    expect(status(await analyst.client.post(root+'/invitations/accept',{headers,data:{token:invite.token}}))).toBe(404);
    const invitationList=await data<ApiPage<object>>(await owner.client.get(workspace+'/invitations'));
    expect(invitationList.items[0]).not.toHaveProperty('token');
    expect(invitationList.items[0]).not.toHaveProperty('token_hash');
    expect(invitationList.items[0]).not.toHaveProperty('recipientHash');
    const editorInvite=await data<{token:string;id:string}>(await owner.client.post(workspace+'/invitations',{headers,data:{email:editor.email,role:'editor'}}),201);
    await data(await editor.client.post(root+'/invitations/accept',{headers,data:{token:editorInvite.token}}));


    const productInput={
      name:'Synthetic waxed tote '+prefix,slug:prefix+'-waxed-tote',category:'accessories',
      description:'Synthetic archive fixture for a discontinued bag.',discontinuedConfirmed:true,releaseYear:2014,releaseDate:'2014-05-19',history:'History reported by the synthetic brand.',discontinuedYear:2020,
      colours:['Ink'],materials:['Waxed cotton'],variants:['Ink'],sizes:['Standard'],
      provenance:{kind:'brand',reference:'Internal synthetic source '+prefix,rights:'Synthetic authorized fixture',retrievedOn:'2025-01-01'},
    } satisfies EngineInputs['editorial'];
    expect(status(await analyst.client.post(workspace+'/products',{headers,data:productInput}))).toBe(403);
    const product=await data<Product>(await owner.client.post(workspace+'/products',{headers,data:productInput}),201);
    const path=workspace+'/products/'+product.id;
    const publicPath=root+'/catalogue/'+product.id;
    expect(product.lifecycle).toBe('Draft');
    expect(status(await owner.client.post(workspace+'/products',{headers,data:productInput}))).toBe(409);
    expect(status(await editor.client.post(workspace+'/products',{headers,data:{
      ...productInput,slug:productInput.slug+'-copy',name:productInput.name.replaceAll(' ','--'),
    }}))).toBe(409);

    expect(status(await other.client.get(path))).toBe(404);
    expect(status(await other.client.get(foreign+'/products/'+product.id))).toBe(404);
    expect(status(await request.get(publicPath))).toBe(404);
    expect(status(await request.get('/products/'+product.slug))).toBe(404);
    const publish={archive:true,discover:true,embedded:true,evidence:'Synthetic release authorization.'};
    expect(status(await owner.client.put(path+'/publication',{headers,data:publish}))).toBe(409);
    async function lifecycle(target:Lifecycle, feasibility:'unknown'|'confirmed'='confirmed', expected=200) {
      return data(await owner.client.post(path+'/lifecycle',{headers,data:{
        status:target,reason:'Synthetic lifecycle decision for '+target,feasibility,exclusions:[],
      }}),expected);
    }
    expect(status(await owner.client.post(path+'/lifecycle',{headers,data:{status:'R5',reason:'Synthetic skip attempt',feasibility:'confirmed',exclusions:[]}}))).toBe(409);
    await lifecycle('R1','unknown');
    expect(status(await request.get(publicPath))).toBe(404);
    expect(status(await editor.client.put(path+'/publication',{headers,data:publish}))).toBe(403);
    await direct(editor.id,async connection=>{
      await expect(connection.query(`UPDATE reissue_engine.product_controls SET discover=true,
        publication_evidence='Synthetic authorization',published_at=now() WHERE product_id=$1`,[product.id]))
        .rejects.toMatchObject({code:'42501'});
    });
    await data(await owner.client.put(path+'/publication',{headers,data:{...publish,discover:false}}));
    expect(status(await request.get(publicPath))).toBe(404);
    const archive=await data<{products:ApiPage<PublicProduct>}>(await request.get(root+'/archives/'+brandSlug));
    expect(archive.products.items.map(p=>p.id)).toEqual([product.id]);
    await data(await owner.client.put(path+'/publication',{headers,data:publish}));
    const publicView=await data<{product:PublicProduct;campaign:Campaign|null}>(await request.get(publicPath));
    expect(publicView.product.id).toBe(product.id);
    expect(publicView.product).toMatchObject({releaseDate:'2014-05-19',history:productInput.history});
    expect(publicView.product).not.toHaveProperty('provenance');
    expect(publicView.product).not.toHaveProperty('feasibility');
    expect(publicView.campaign).toBeNull();
    expect(status(await request.get(publicPath+'?source=archive&brandSlug=wrong-brand'))).toBe(404);
    await direct(editor.id,async connection=>{
      await expect(connection.query('UPDATE public.product_records SET history=$2 WHERE id=$1',[product.id,'Unauthorized editorial change']))
        .rejects.toMatchObject({code:'23514'});
    });
    await direct(other.id,async connection=>{
      await expect(connection.query('SELECT * FROM reissue_engine.demand_buckets')).rejects.toMatchObject({code:'42501'});
    });
    expect(status(await request.get('/products/'+product.slug))).toBe(404);
    expect((await fixture.query('SELECT 1 FROM product_search WHERE product_id=$1',[product.id])).rowCount).toBe(0);
    expect((await fixture.query('SELECT count(*) FROM product_records WHERE id=$1',[product.id])).rows[0].count).toBe('1');
    const empty=await data<{demand:DemandIntelligence}>(await owner.client.get(path+'/intelligence'));
    expect(empty.demand).toMatchObject({sampleSize:0,confidence:'empty',prices:[],trends:[]});

    const secondProduct=await data<Product>(await owner.client.post(workspace+'/products',{headers,data:{
      ...productInput,name:'Synthetic second '+prefix,slug:prefix+'-second',
    }}),201);
    const firstPage=await data<ApiPage<Product>>(await analyst.client.get(workspace+'/products?limit=1'));
    expect(firstPage.items[0].id).toBe(secondProduct.id);
    const edited=await data<{releaseDate:string;history:string;description:string}>(await editor.client.patch(workspace+'/products/'+secondProduct.id,{headers,data:{
      ...productInput,releaseDate:undefined,history:undefined,name:'Synthetic second '+prefix,slug:prefix+'-second',
      description:'An updated description for the synthetic brand record.',
    }}));
    expect(edited).toMatchObject({releaseDate:'2014-05-19',history:productInput.history,description:'An updated description for the synthetic brand record.'});

    const secondPage=await data<ApiPage<Product>>(await analyst.client.get(workspace+'/products?limit=1&cursor='+firstPage.nextCursor));
    expect(secondPage.items[0].id).toBe(product.id);
    expect(secondPage.nextCursor).toBeNull();
    expect(status(await request.get(root+'/catalogue?limit=1&limit=2'))).toBe(400);
    expect(status(await request.get(root+'/catalogue?cursor=abc'))).toBe(400);
    const publicSearch=await data<ApiPage<PublicProduct>>(await request.get(root+'/catalogue?q='+prefix));
    expect(publicSearch.items.map(p=>p.id)).toEqual([product.id]);

    await lifecycle('R2');
    const campaignInput={
      productId:product.id,title:'Synthetic validation run',opensAt:new Date(Date.now()-60000).toISOString(),
      closesAt:new Date(Date.now()+86400000).toISOString(),currency:'EUR',priceMinor:8000,variants:['Ink'],
      productionRequirements:{minimumOrderQuantity:10,manufacturingCostMinor:4000,fixedCostMinor:10000,variableCostMinor:1000},
    } satisfies EngineInputs['campaignCreate'];
    expect(status(await other.client.post(foreign+'/campaigns',{headers,data:campaignInput}))).toBe(404);
    const campaign=await data<Campaign>(await owner.client.post(workspace+'/campaigns',{headers,data:campaignInput}),201);
    const campaignPath=workspace+'/campaigns/'+campaign.id;
    expect(status(await other.client.get(foreign+'/campaigns/'+campaign.id))).toBe(404);
    const reason='Synthetic campaign review decision.';
    expect(status(await owner.client.post(campaignPath+'/lifecycle',{headers,data:{status:'closed',decision:'decline',reason}}))).toBe(409);
    await data(await owner.client.post(campaignPath+'/lifecycle',{headers,data:{status:'active',reason}}));
    expect((await data<{campaign:Campaign}>(await request.get(publicPath))).campaign.id).toBe(campaign.id);

    const signals=root+'/demand/'+product.id;
    const signal={source:'discover',campaignId:campaign.id,willingnessMinor:8500,currency:'EUR',variant:'Ink',purchaseIntent:'likely'} satisfies EngineInputs['demand'];
    expect(status(await request.put(signals,{headers,data:signal}))).toBe(401);
    expect(status(await consumer.client.put(signals,{headers:{origin:'https://invalid.example.test'},data:signal}))).toBe(403);
    expect(status(await consumer.client.put(signals,{headers,data:{...signal,willingnessMinor:-1}}))).toBe(400);
    expect(status(await consumer.client.put(signals,{headers,data:{...signal,currency:'USD'}}))).toBe(409);
    expect(status(await consumer.client.put(signals,{headers,data:{...signal,source:'embedded',brandSlug:'wrong'}}))).toBe(404);

    const responses=await Promise.all(Array.from({length:5},()=>consumer.client.put(signals,{headers,data:signal})));
    const same=await Promise.all(responses.map(response=>data(response)));
    for(const entry of same) expect(entry).toEqual(same[0]);
    const suppressed=await data<{demand:DemandIntelligence}>(await owner.client.get(path+'/intelligence'));
    expect(suppressed.demand).toMatchObject({sampleSize:null,confidence:'suppressed',sources:[],prices:[]});
    for(const person of [consumer2,consumer3,consumer4,consumer5]) await data(await person.client.put(signals,{headers,data:signal}));
    await data(await consumer.client.put(signals,{headers,data:{...signal,campaignId:undefined}}));
    const corrected=await data<{source:string;willingnessMinor:number}>(await consumer.client.patch(signals,{headers,data:{
      willingnessMinor:9000,currency:'EUR',variant:'Ink',purchaseIntent:'very_likely',
    }}));
    expect(corrected).toMatchObject({source:'discover',willingnessMinor:9000});
    expect(status(await other.client.patch(signals,{headers,data:{purchaseIntent:'likely'}}))).toBe(404);
    const mySignals=await data<ApiPage<{campaignId:string|null}>>(await consumer.client.get(root+'/demand?limit=1'));
    expect(mySignals.items[0].campaignId).toBe(campaign.id);
    const nextSignal=await data<ApiPage<{campaignId:string|null}>>(await consumer.client.get(root+'/demand?limit=1&cursor='+mySignals.nextCursor));
    expect(nextSignal.items[0].campaignId).toBeNull();

    const aggregate=await data<{demand:DemandIntelligence;opportunity:{score:number|null}}>(await analyst.client.get(path+'/intelligence'));
    expect(aggregate.demand).toMatchObject({
      sampleSize:5,confidence:'limited',sources:[{source:'discover',count:5}],prices:[{currency:'EUR',lower_minor:8500,count:5}],
      variants:[{variant:'Ink',count:5}],purchaseIntent:[{purchase_intent:'likely',count:5}],
    });
    expect(aggregate.opportunity.score).toBeGreaterThan(0);
    expect(aggregate.demand.priceSpecificIntent).toEqual([{currency:'EUR',lower_minor:8500,count:5}]);
    expect(aggregate.demand.origins).toEqual([{origin:'reissue',count:5}]);
    expect(aggregate.demand.trendSeries.daily[0]?.count).toBe(5);
    expect(aggregate.demand.trendSeries.weekly[0]?.count).toBe(5);
    expect(aggregate.demand.trendSeries.monthly[0]?.count).toBe(5);
    expect(aggregate.demand.growthRateBps).toBeNull();
    const brandSummary=await data<WorkspaceIntelligence>(await analyst.client.get(workspace+'/intelligence?limit=1'));
    expect(brandSummary.demand.sampleSize).toBe(5);
    expect(brandSummary.popularity.items[0]).toMatchObject({productId:product.id,verifiedRequests:5});
    expect(brandSummary.popularity.nextCursor).not.toBeNull();
    expect((await data<WorkspaceIntelligence>(await analyst.client.get(workspace+'/intelligence?limit=1&cursor='+brandSummary.popularity.nextCursor)))
      .popularity.items[0]).toMatchObject({productId:secondProduct.id,verifiedRequests:null});
    expect(status(await other.client.get(workspace+'/intelligence'))).toBe(404);

    const campaignDemand=await data<{demand:DemandIntelligence}>(await owner.client.get(path+'/intelligence?campaignId='+campaign.id));
    expect(campaignDemand.demand.sampleSize).toBe(5);
    await direct(other.id,async connection=>{
      expect((await connection.query('SELECT id FROM public.product_records WHERE id=$1',[product.id])).rowCount).toBe(0);
      expect((await connection.query('SELECT * FROM reissue_engine.demand')).rowCount).toBe(0);
      expect((await connection.query('SELECT reissue_engine.product_intelligence($1,$2,NULL) AS data',[brand.id,product.id])).rows[0].data).toBeNull();
    });
    await direct(owner.id,async connection=>{
      expect((await connection.query('SELECT * FROM reissue_engine.demand')).rowCount).toBe(0);
      await expect(connection.query('SELECT * FROM reissue_engine.demand_presence')).rejects.toMatchObject({code:'42501'});
    });
    await direct(consumer.id,async connection=>{
      expect((await connection.query('SELECT * FROM reissue_engine.demand')).rowCount).toBe(2);
      await expect(connection.query('SELECT email FROM public.profiles')).rejects.toMatchObject({code:'42501'});
    });
    const csv=await owner.client.get(workspace+'/export?format=csv&limit=1');
    expect(csv.status()).toBe(200);
    expect(csv.headers()['x-next-cursor']).toBeTruthy();
    expect(await csv.text()).toContain('productId,name,lifecycle,verifiedRequests,confidence');
    expect(await csv.text()).not.toContain(consumer.email);
    expect((await data<ApiPage<{verifiedRequests:number}>>(await owner.client.get(workspace+'/export'))).items.find(p=>p.verifiedRequests===5)).toBeDefined();
    const accountExport=await (await consumer.client.get('/account/export')).json();
    expect(accountExport.engineDemand).toHaveLength(2);
    const forecast=await data<{base:{estimatedSales:number;productionQuantity:number;estimatedContributionMinor:number}}>(
      await owner.client.post(path+'/scenarios',{headers,data:scenarios}));
    expect(forecast.base).toMatchObject({estimatedSales:1,productionQuantity:10,estimatedContributionMinor:-43000});

    expect(await data(await consumer.client.delete(signals,{headers}))).toEqual({withdrawn:true});
    expect(await data(await consumer.client.delete(signals,{headers}))).toEqual({withdrawn:false});
    expect((await fixture.query('SELECT verified_requests FROM reissue_engine.demand_totals WHERE product_id=$1',[product.id])).rows[0].verified_requests).toBe(5);
    await data(await owner.client.post(campaignPath+'/lifecycle',{headers,data:{status:'paused',reason}}));
    expect((await data<{campaign:null}>(await request.get(publicPath))).campaign).toBeNull();
    expect(status(await other.client.put(signals,{headers,data:signal}))).toBe(404);
    await data(await owner.client.post(campaignPath+'/lifecycle',{headers,data:{status:'active',reason}}));
    await data(await owner.client.post(campaignPath+'/lifecycle',{headers,data:{status:'paused',reason}}));
    await lifecycle('R3');
    await lifecycle('R4');
    expect(status(await owner.client.post(path+'/lifecycle',{headers,data:{status:'R5',reason:'No evidence yet.',feasibility:'confirmed',exclusions:[]}}))).toBe(409);
    await data(await owner.client.post(campaignPath+'/lifecycle',{headers,data:{status:'closed',decision:'produce',reason,scenarios}}));
    const date=new Date().toISOString().slice(0,10);
    const outcome=await data<Outcome>(await owner.client.post(campaignPath+'/outcomes',{headers,data:{
      periodStart:date,periodEnd:date,coversFullRun:true,unitsManufactured:10,unitsSold:5,returns:1,netRevenueMinor:39000,currency:'EUR',
      source:'Synthetic ledger for local integration test',campaignExpensesMinor:35000,coversAllCampaignCosts:true,matchedCohort:{requests:5,buyers:3,evidence:'Matched synthetic campaign cohort.'},
    }}),201);
    expect(outcome).toMatchObject({status:'brand_reported',observedConversionBps:null,sellThroughBps:5000,scenarioComparison:{salesDelta:4}});
    const reviewPath=campaignPath+'/outcomes/'+outcome.id+'/review';
    const review={status:'independently_verified',evidence:'Isolated scenario audit of synthetic ledger.'};
    expect(status(await owner.client.post(reviewPath,{headers,data:review}))).toBe(403);
    const reviewed=await data<Outcome>(await admin.client.post(reviewPath,{headers,data:review}));
    expect(reviewed).toMatchObject({
      observedConversionBps:6000,conversionDifferenceBps:3000,
      scenarioComparison:{plannedRevenueMinor:8000,revenueDeltaMinor:31000,expenseDeltaMinor:-16000,contributionDeltaMinor:47000},
    });
    const history=await data<ApiPage<CampaignHistory>>(await owner.client.get(workspace+'/campaigns?productId='+product.id));
    expect(history.items[0].latestFullRun).toMatchObject({id:outcome.id,status:'independently_verified',campaignExpensesMinor:35000});
    await lifecycle('R5');
    const audit=await data<ApiPage<{action:string}>>(await owner.client.get(workspace+'/audit'));
    expect(audit.items.map(row=>row.action)).toContain('outcome.reviewed');
    await data(await owner.client.delete(workspace+'/members/'+analyst.id,{headers}));
    expect(status(await analyst.client.get(workspace))).toBe(404);

    expect(await action(consumer.client,{action:'delete-account',password})).toContain('Your account was deleted.');
    expect(status(await consumer.client.get(root+'/demand'))).toBe(401);
    expect((await fixture.query('SELECT 1 FROM reissue_engine.demand_presence WHERE user_id=$1',[consumer.id])).rowCount).toBe(0);
    expect((await fixture.query('SELECT 1 FROM reissue_engine.demand_scope_first WHERE user_id=$1',[consumer.id])).rowCount).toBe(0);
    expect((await data<WorkspaceIntelligence>(await owner.client.get(workspace+'/intelligence'))).demand.sampleSize).toBeNull();

    expect((await fixture.query('SELECT verified_requests FROM reissue_engine.demand_totals WHERE product_id=$1',[product.id])).rows[0].verified_requests).toBe(4);
    await data(await editor.client.post(path+'/lifecycle',{headers,data:{
      status:'RX',reason:'Synthetic regulatory review is pending.',feasibility:'confirmed',exclusions:['unresolved_regulatory'],
    }}));
    expect(status(await request.get(publicPath))).toBe(404);
    expect(await action(editor.client,{action:'delete-account',password})).toContain('Your account was deleted.');
    expect((await fixture.query('SELECT 1 FROM reissue_engine.invitations WHERE id=$1',[editorInvite.id])).rowCount).toBe(0);
    const throttled=await Promise.all(Array.from({length:31},()=>consumer3.client.put(signals,{headers,data:signal})));
    expect(throttled.filter(response=>response.status()===429).length).toBeGreaterThan(0);

  } finally {
    await Promise.all(contexts.map(context=>context.dispose()));
    await Promise.all([fixture.end(),restricted.end()]);
  }
});
