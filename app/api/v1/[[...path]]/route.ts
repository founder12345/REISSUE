import { type NextRequest } from 'next/server';
import { z } from 'zod';
import type { PoolClient } from 'pg';
import { limit, viewer } from '@/lib/auth';
import { configuredOrigin } from '@/lib/site';
import { engineSchemas, type EngineQuery } from '@/lib/engine/contracts';
import { workspaceIntelligence } from '@/lib/engine/intelligence';
import { engineTransaction, EngineError, verifiedActor } from '@/lib/engine/db';
import * as workspace from '@/lib/engine/workspaces';
import * as catalogue from '@/lib/engine/catalogue';
import * as campaigns from '@/lib/engine/campaigns';
import * as demand from '@/lib/engine/demand';
import { aggregateExport } from '@/lib/engine/exports';

export const runtime='nodejs';
export const dynamic='force-dynamic';
type Method='GET'|'POST'|'PUT'|'PATCH'|'DELETE';
type Context={
  client:PoolClient; actor:string; brandId:string; productId:string; id:string; outcomeId:string; slug:string;
  query:EngineQuery; body:<S extends z.ZodType>(schema:S)=>Promise<z.output<S>>;
};
type Endpoint={
  method:Method; path:RegExp; run:(context:Context)=>Promise<unknown>; public?:boolean; created?:boolean;
};
const routes:Endpoint[]=[
  {method:'GET',path:/^catalogue$/,public:true,run:c=>catalogue.catalogueList(c.client,c.query)},
  {method:'GET',path:/^catalogue\/(?<productId>[^/]+)$/,public:true,run:c=>catalogue.publicProduct(c.client,c.productId,c.query)},
  {method:'GET',path:/^archives\/(?<slug>[^/]+)$/,public:true,run:c=>catalogue.publicArchive(c.client,c.slug,c.query)},
  {method:'GET',path:/^workspaces$/,run:c=>workspace.workspaceList(c.client,c.query)},
  {method:'POST',path:/^workspaces$/,created:true,run:async c=>workspace.provisionWorkspace(c.client,c.actor,await c.body(engineSchemas.workspaceProvision))},
  {method:'GET',path:/^workspaces\/(?<brandId>[^/]+)$/,run:c=>workspace.workspaceOverview(c.client,c.brandId)},
  {method:'GET',path:/^workspaces\/(?<brandId>[^/]+)\/intelligence$/,run:c=>workspaceIntelligence(c.client,c.brandId,c.query)},
  {method:'PATCH',path:/^workspaces\/(?<brandId>[^/]+)$/,run:async c=>workspace.updateWorkspace(c.client,c.actor,c.brandId,await c.body(engineSchemas.workspace))},
  {method:'GET',path:/^workspaces\/(?<brandId>[^/]+)\/members$/,run:c=>workspace.listMembers(c.client,c.brandId,c.query)},
  {method:'GET',path:/^workspaces\/(?<brandId>[^/]+)\/audit$/,run:c=>workspace.listAudit(c.client,c.brandId,c.query)},
  {method:'DELETE',path:/^workspaces\/(?<brandId>[^/]+)\/members\/(?<id>[^/]+)$/,run:c=>workspace.removeMember(c.client,c.actor,c.brandId,c.id)},
  {method:'GET',path:/^workspaces\/(?<brandId>[^/]+)\/invitations$/,run:c=>workspace.listInvitations(c.client,c.brandId,c.query)},
  {method:'POST',path:/^workspaces\/(?<brandId>[^/]+)\/invitations$/,created:true,
    run:async c=>workspace.inviteMember(c.client,c.actor,c.brandId,await c.body(engineSchemas.invitation))},
  {method:'DELETE',path:/^workspaces\/(?<brandId>[^/]+)\/invitations\/(?<id>[^/]+)$/,run:c=>workspace.revokeInvitation(c.client,c.actor,c.brandId,c.id)},
  {method:'POST',path:/^invitations\/accept$/,run:async c=>workspace.acceptInvitation(c.client,c.actor,(await c.body(engineSchemas.invitationAccept)).token)},
  {method:'GET',path:/^workspaces\/(?<brandId>[^/]+)\/products$/,run:c=>catalogue.brandProducts(c.client,c.brandId,c.query)},
  {method:'POST',path:/^workspaces\/(?<brandId>[^/]+)\/products$/,created:true,
    run:async c=>catalogue.editProduct(c.client,c.actor,c.brandId,null,await c.body(engineSchemas.editorial))},
  {method:'GET',path:/^workspaces\/(?<brandId>[^/]+)\/products\/(?<productId>[^/]+)$/,run:c=>catalogue.privateProduct(c.client,c.brandId,c.productId)},
  {method:'PATCH',path:/^workspaces\/(?<brandId>[^/]+)\/products\/(?<productId>[^/]+)$/,
    run:async c=>catalogue.editProduct(c.client,c.actor,c.brandId,c.productId,await c.body(engineSchemas.editorial))},
  {method:'POST',path:/^workspaces\/(?<brandId>[^/]+)\/products\/(?<productId>[^/]+)\/lifecycle$/,
    run:async c=>catalogue.changeLifecycle(c.client,c.actor,c.brandId,c.productId,await c.body(engineSchemas.lifecycleDecision))},
  {method:'PUT',path:/^workspaces\/(?<brandId>[^/]+)\/products\/(?<productId>[^/]+)\/publication$/,
    run:async c=>catalogue.changePublication(c.client,c.actor,c.brandId,c.productId,await c.body(engineSchemas.publication))},
  {method:'GET',path:/^workspaces\/(?<brandId>[^/]+)\/products\/(?<productId>[^/]+)\/intelligence$/,
    run:c=>catalogue.productIntelligence(c.client,c.brandId,c.productId,c.query.campaignId)},
  {method:'POST',path:/^workspaces\/(?<brandId>[^/]+)\/products\/(?<productId>[^/]+)\/scenarios$/,
    run:async c=>catalogue.scenariosForProduct(c.client,c.brandId,c.productId,await c.body(engineSchemas.scenarioSet),c.query)},
  {method:'GET',path:/^workspaces\/(?<brandId>[^/]+)\/campaigns$/,run:c=>campaigns.listCampaigns(c.client,c.brandId,c.query)},
  {method:'POST',path:/^workspaces\/(?<brandId>[^/]+)\/campaigns$/,created:true,run:async c=>{
    const {productId,...input}=await c.body(engineSchemas.campaignCreate);
    return campaigns.saveCampaign(c.client,c.actor,c.brandId,null,productId,input);
  }},
  {method:'GET',path:/^workspaces\/(?<brandId>[^/]+)\/campaigns\/(?<id>[^/]+)$/,run:c=>campaigns.campaign(c.client,c.brandId,c.id)},
  {method:'PATCH',path:/^workspaces\/(?<brandId>[^/]+)\/campaigns\/(?<id>[^/]+)$/,
    run:async c=>campaigns.saveCampaign(c.client,c.actor,c.brandId,c.id,null,await c.body(engineSchemas.campaignDraft))},
  {method:'POST',path:/^workspaces\/(?<brandId>[^/]+)\/campaigns\/(?<id>[^/]+)\/lifecycle$/,
    run:async c=>campaigns.changeCampaignState(c.client,c.actor,c.brandId,c.id,await c.body(engineSchemas.campaignDecision))},
  {method:'GET',path:/^workspaces\/(?<brandId>[^/]+)\/campaigns\/(?<id>[^/]+)\/outcomes$/,
    run:c=>campaigns.listOutcomes(c.client,c.brandId,c.id,c.query)},
  {method:'POST',path:/^workspaces\/(?<brandId>[^/]+)\/campaigns\/(?<id>[^/]+)\/outcomes$/,created:true,
    run:async c=>campaigns.fileOutcome(c.client,c.actor,c.brandId,c.id,await c.body(engineSchemas.outcome))},
  {method:'POST',path:/^workspaces\/(?<brandId>[^/]+)\/campaigns\/(?<id>[^/]+)\/outcomes\/(?<outcomeId>[^/]+)\/review$/,
    run:async c=>campaigns.reviewOutcome(c.client,c.actor,c.brandId,c.id,c.outcomeId,await c.body(engineSchemas.outcomeReview))},
  {method:'GET',path:/^workspaces\/(?<brandId>[^/]+)\/export$/,run:c=>aggregateExport(c.client,c.brandId,c.query)},
  {method:'GET',path:/^demand$/,run:c=>demand.ownDemand(c.client,c.actor,c.query)},
  {method:'PUT',path:/^demand\/(?<productId>[^/]+)$/,
    run:async c=>demand.submitDemand(c.client,c.actor,c.productId,await c.body(engineSchemas.demand))},
  {method:'PATCH',path:/^demand\/(?<productId>[^/]+)$/,
    run:async c=>demand.correctDemand(c.client,c.actor,c.productId,c.query.campaignId,await c.body(engineSchemas.demandCorrection))},
  {method:'DELETE',path:/^demand\/(?<productId>[^/]+)$/,run:c=>demand.withdrawDemand(c.client,c.actor,c.productId,c.query.campaignId)},
];

const jsonHeaders={'Cache-Control':'private, no-store'};
const maxBody=24_576;
async function body<S extends z.ZodType>(request:NextRequest,schema:S):Promise<z.output<S>> {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json' || !request.body) {
    throw new EngineError(400,'INVALID_INPUT','Provide an application/json body.');
  }
  if (Number(request.headers.get('content-length'))>maxBody) throw new EngineError(413,'BODY_TOO_LARGE','Request body is too large.');
  const reader=request.body.getReader();
  const chunks:Buffer[]=[];
  let size=0;
  try {
    while (true) {
      const {value,done}=await reader.read();
      if (done) break;
      size+=value.byteLength;
      if (size>maxBody) {
        await reader.cancel();
        throw new EngineError(413,'BODY_TOO_LARGE','Request body is too large.');
      }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  let value:unknown;
  try { value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))); }
  catch { throw new EngineError(400,'INVALID_INPUT','Malformed JSON.'); }
  return schema.parse(value);
}

const routeParams=z.object({
  brandId:engineSchemas.id.optional(),productId:engineSchemas.id.optional(),slug:engineSchemas.slug.optional(),
  id:engineSchemas.uuid.optional(),outcomeId:engineSchemas.uuid.optional(),
});
function failure(error:unknown) {
  if (error instanceof EngineError) return jsonError(error.status,error.code,error.message);
  if (error instanceof z.ZodError) {
    const field=error.issues[0]?.path.filter(part=>typeof part!=='symbol').join('.');
    return jsonError(400,'INVALID_INPUT',field ? 'Invalid field: '+field+'.' : 'Invalid request values.');
  }
  const code=typeof error==='object'&&error!==null&&'code' in error ? error.code : null;
  if (code==='P0002') return jsonError(404,'NOT_FOUND','Resource unavailable.');
  if (code==='42501') return jsonError(403,'FORBIDDEN','Access denied.');
  if (code==='23505') return jsonError(409,'CONFLICT','A matching record already exists.');
  if (code==='23514'||code==='23503') return jsonError(409,'CONFLICT','The requested change conflicts with the current state or permitted values.');
  const safeCode=typeof code==='string'&&/^[A-Z0-9_]{1,24}$/.test(code) ? code : 'UNEXPECTED';
  console.error('REISSUE Engine request failed',safeCode);
  return jsonError(503,'UNAVAILABLE','The request could not be completed.');
}
function jsonError(status:number,code:string,message:string) {
  return Response.json({error:{code,message}},{status,headers:jsonHeaders});
}

type RouteArguments={params:Promise<{path?:string[]}>};
async function dispatch(request:NextRequest,{params}:RouteArguments) {
  try {
    const path=(await params).path??[];
    if (path.some(segment=>segment.includes('/'))) return jsonError(404,'NOT_FOUND','Route unavailable.');
    const joined=path.join('/');
    const route=routes.find(item=>item.method===request.method&&item.path.test(joined));
    if (!route) return jsonError(404,'NOT_FOUND','Route unavailable.');
    const url=request.nextUrl;
    if (request.method!=='GET'&&request.headers.get('origin')!==(configuredOrigin()??url.origin)) {
      return jsonError(403,'FORBIDDEN','Invalid request origin.');
    }
    const matches=routeParams.parse(route.path.exec(joined)?.groups??{});
    const search=Object.fromEntries(url.searchParams);
    if (Object.keys(search).length!==url.searchParams.size) return jsonError(400,'INVALID_INPUT','Repeated query parameter.');
    const query=engineSchemas.query.parse(search);
    const user=route.public?null:await viewer();
    if (!route.public&&!user) return jsonError(401,'UNAUTHENTICATED','Sign in to continue.');
    if (user&&request.method!=='GET'&&!await limit('engine:write:'+user.id,30,60)) {
      return jsonError(429,'RATE_LIMITED','Wait before trying again.');
    }
    if (user&&joined.endsWith('/export')&&!await limit('engine:export:'+user.id,12,60)) {
      return jsonError(429,'RATE_LIMITED','Wait before trying again.');
    }
    // Parse the bounded request before opening a database transaction.
    const expectedBody=request.method==='GET'||request.method==='DELETE'?undefined:await body(request,z.unknown());
    const result=await engineTransaction(user?.id??null,async client=>route.run({
      client,actor:user?await verifiedActor(client):'',brandId:matches.brandId??'',productId:matches.productId??'',
      id:matches.id??'',outcomeId:matches.outcomeId??'',slug:matches.slug??'',query,
      body:async schema=>schema.parse(expectedBody),
    }));
    if (result instanceof Response) return result;
    return Response.json({data:result},{status:route.created?201:200,headers:jsonHeaders});
  } catch (error) { return failure(error); }
}

export const GET=dispatch;
export const POST=dispatch;
export const PUT=dispatch;
export const PATCH=dispatch;
export const DELETE=dispatch;
