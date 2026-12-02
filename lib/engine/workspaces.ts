import { createHash, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { z } from 'zod';
import { engineSchemas, type EngineQuery, type Role, type Workspace, type WorkspaceOverview, type WorkspaceInvitation, type WorkspaceMember, type WorkspaceAuditEvent } from './contracts';
import { audit, decodeCursor, EngineError, one, page, requireRow } from './db';

const fields=`b.id,b.name,b.slug,w.archive_enabled AS "archiveEnabled",w.archive_intro AS "archiveIntro",
  w.accent_hex AS "accentHex",reissue_engine.member_role(b.id) AS role`;

export async function workspaceList(client:PoolClient, query:EngineQuery) {
  const limit=query.limit??20;
  const {rows}=await client.query<Workspace>(`SELECT ${fields}
    FROM reissue_engine.workspaces w JOIN public.brands b ON b.id=w.brand_id
    WHERE ($1::bigint IS NULL OR b.id<$1) ORDER BY b.id DESC LIMIT $2`,
    [decodeCursor(query.cursor,engineSchemas.id),limit+1]);
  return page(rows,limit,row=>row.id);
}
export async function workspaceOverview(client:PoolClient, brandId:string) {
  return one<WorkspaceOverview>(client,`SELECT ${fields},
    (SELECT count(*)::int FROM reissue_engine.product_controls WHERE brand_id=b.id) AS "catalogueCount",
    (SELECT count(*)::int FROM reissue_engine.campaigns WHERE brand_id=b.id AND status='active'
      AND opens_at<=now() AND now()<closes_at) AS "activeCampaignCount"
    FROM reissue_engine.workspaces w JOIN public.brands b ON b.id=w.brand_id WHERE b.id=$1`,[brandId]);
}
export async function workspaceRole(client:PoolClient, brandId:string, roles:Role[]) {
  const row=await one<{role:Role|null}>(client,`SELECT reissue_engine.member_role(brand_id) AS role
      FROM reissue_engine.workspaces WHERE brand_id=$1`,[brandId]);
  if (!row.role || !roles.includes(row.role)) throw new EngineError(403,'FORBIDDEN','Your workspace role cannot perform this action.');
  return row.role;
}
export async function provisionWorkspace(client:PoolClient, actor:string, input:z.output<typeof engineSchemas.workspaceProvision>) {
  if (!input.ownerEmail) {
    const {claimed}=await one<{claimed:boolean}>(client,'SELECT reissue_engine.claim_workspace($1) AS claimed',[input.brandId]);
    if (!claimed) throw new EngineError(403,'FORBIDDEN','Approved brand ownership is required.');
    await audit(client,input.brandId,actor,'workspace.opened',input.brandId);
    return workspaceOverview(client,input.brandId);
  }
  const {allowed}=await one<{allowed:boolean}>(client,'SELECT reissue_engine.is_admin() AS allowed');
  if (!allowed) throw new EngineError(403,'FORBIDDEN','Administrator access is required.');
  const {owner}=await one<{owner:string|null}>(client,'SELECT reissue_engine.provisioning_owner($1) AS owner',[input.ownerEmail]);
  if (!owner) throw new EngineError(404,'NOT_FOUND','A verified owner account is required.');
  await one(client,'SELECT id FROM public.brands WHERE id=$1',[input.brandId]);
  await client.query('INSERT INTO reissue_engine.workspaces(brand_id) VALUES($1)',[input.brandId]);
  await client.query("INSERT INTO reissue_engine.members(brand_id,user_id,role) VALUES($1,$2,'owner')",[input.brandId,owner]);
  await audit(client,input.brandId,actor,'workspace.provisioned',input.brandId);
  return workspaceOverview(client,input.brandId);
}
export async function updateWorkspace(client:PoolClient, actor:string, brandId:string, input:z.output<typeof engineSchemas.workspace>) {
  await workspaceRole(client,brandId,['owner']);
  await client.query('UPDATE reissue_engine.workspaces SET archive_enabled=$2,archive_intro=$3,accent_hex=$4 WHERE brand_id=$1',
    [brandId,input.archiveEnabled,input.archiveIntro,input.accentHex]);
  await audit(client,brandId,actor,'workspace.settings',brandId,{archiveEnabled:input.archiveEnabled});
  return workspaceOverview(client,brandId);
}

const tokenHash=(token:string)=>createHash('sha256').update(token).digest('hex');
export async function inviteMember(client:PoolClient, actor:string, brandId:string, input:z.output<typeof engineSchemas.invitation>) {
  await workspaceRole(client,brandId,['owner']);
  const recipientHash=tokenHash(input.email);
  await client.query(`UPDATE reissue_engine.invitations SET status='revoked' WHERE brand_id=$1 AND recipient_hash=$2
    AND status='pending' AND expires_at<=now()`,[brandId,recipientHash]);
  const token=randomBytes(32).toString('base64url');
  const invitation=await one<WorkspaceInvitation>(client,`INSERT INTO reissue_engine.invitations(brand_id,recipient_hash,role,token_hash,issued_by)
    VALUES($1,$2,$3,$4,$5) RETURNING id,role,status,expires_at AS "expiresAt"`,[brandId,recipientHash,input.role,tokenHash(token),actor]);
  await audit(client,brandId,actor,'invitation.issued',invitation.id);
  return {...invitation,token};
}
export async function acceptInvitation(client:PoolClient, actor:string, token:string) {
  const {id}=await one<{id:string|null}>(client,'SELECT reissue_engine.accept_invitation($1) AS id',[tokenHash(token)]);
  const brandId=requireRow(id,'Invitation is unavailable or expired.');
  await audit(client,brandId,actor,'invitation.accepted',brandId);
  return workspaceOverview(client,brandId);
}
export async function listInvitations(client:PoolClient, brandId:string, query:EngineQuery) {
  await workspaceRole(client,brandId,['owner']);
  const limit=query.limit??20;
  const {rows}=await client.query<WorkspaceInvitation & {createdAt:string}>(`SELECT id,role,status,created_at AS "createdAt",expires_at AS "expiresAt"
    FROM reissue_engine.invitations WHERE brand_id=$1 AND ($2::uuid IS NULL OR id<$2) ORDER BY id DESC LIMIT $3`,
    [brandId,decodeCursor(query.cursor,engineSchemas.uuid),limit+1]);
  return page(rows,limit,row=>row.id);
}
export async function revokeInvitation(client:PoolClient, actor:string, brandId:string, id:string) {
  await workspaceRole(client,brandId,['owner']);
  const row=await one(client,`UPDATE reissue_engine.invitations SET status='revoked'
    WHERE brand_id=$1 AND id=$2 AND status='pending' RETURNING id,status`,[brandId,id]);
  await audit(client,brandId,actor,'invitation.revoked',id);
  return row;
}
export async function listMembers(client:PoolClient, brandId:string, query:EngineQuery) {
  await workspaceRole(client,brandId,['owner']);
  const limit=query.limit??20;
  const {rows}=await client.query<WorkspaceMember>(`SELECT user_id AS id,role,created_at AS "createdAt" FROM reissue_engine.members
    WHERE brand_id=$1 AND ($2::uuid IS NULL OR user_id<$2) ORDER BY user_id DESC LIMIT $3`,
    [brandId,decodeCursor(query.cursor,engineSchemas.uuid),limit+1]);
  return page(rows,limit,row=>row.id);
}
export async function removeMember(client:PoolClient, actor:string, brandId:string, id:string) {
  await workspaceRole(client,brandId,['owner']);
  const row=await one(client,`DELETE FROM reissue_engine.members WHERE brand_id=$1 AND user_id=$2 AND role<>'owner'
    RETURNING user_id AS id`,[brandId,id]);
  await audit(client,brandId,actor,'membership.removed',id);
  return row;
}

export async function listAudit(client:PoolClient, brandId:string, query:EngineQuery) {
  await workspaceRole(client,brandId,['owner']);
  const limit=query.limit??20;
  const {rows}=await client.query<WorkspaceAuditEvent>(`SELECT id,actor_id AS "actorId",action,target,details,created_at AS "createdAt"
    FROM reissue_engine.audit WHERE brand_id=$1 AND ($2::bigint IS NULL OR id<$2) ORDER BY id DESC LIMIT $3`,
    [brandId,decodeCursor(query.cursor,engineSchemas.id),limit+1]);
  return page(rows,limit,row=>row.id);
}
