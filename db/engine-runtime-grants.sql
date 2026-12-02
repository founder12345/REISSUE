\set ON_ERROR_STOP on
BEGIN;
GRANT USAGE ON SCHEMA public,reissue_engine TO :"runtime_role";
GRANT SELECT (id,email_verified_at,disabled_at,role) ON public.profiles TO :"runtime_role";
GRANT SELECT (id,slug,name) ON public.brands,public.categories TO :"runtime_role";
GRANT SELECT, INSERT ON public.product_records TO :"runtime_role";
GRANT UPDATE (slug,name,description,history,model,category_id,release_year,release_date,discontinued_year,
  lifecycle_status,verification_level,colours,materials,variants) ON public.product_records TO :"runtime_role";
GRANT USAGE ON SEQUENCE public.products_id_seq,reissue_engine.audit_id_seq TO :"runtime_role";
GRANT SELECT,INSERT ON reissue_engine.workspaces,reissue_engine.members,
  reissue_engine.product_controls,reissue_engine.campaigns,reissue_engine.outcomes,reissue_engine.audit TO :"runtime_role";
GRANT DELETE ON reissue_engine.members TO :"runtime_role";
GRANT UPDATE (archive_enabled,archive_intro,accent_hex) ON reissue_engine.workspaces TO :"runtime_role";
GRANT INSERT ON reissue_engine.invitations TO :"runtime_role";
GRANT SELECT (id,brand_id,recipient_hash,role,status,created_at,expires_at), UPDATE (status)
  ON reissue_engine.invitations TO :"runtime_role";
GRANT UPDATE (lifecycle,exclusions,feasibility,decision_reason,discontinuation_reason,source_kind,
  source_reference,source_rights,source_retrieved_on,specs,sizes,authorized_image_url,archive,discover,
  embedded,publication_evidence,published_at) ON reissue_engine.product_controls TO :"runtime_role";
GRANT UPDATE (title,status,opens_at,closes_at,currency,price_minor,variants,production_requirements,
  decision,decision_reason,closing_sample_size,scenario_snapshot,closed_at) ON reissue_engine.campaigns TO :"runtime_role";
GRANT UPDATE (status,reviewed_by,review_evidence) ON reissue_engine.outcomes TO :"runtime_role";
GRANT SELECT,INSERT,DELETE,UPDATE (willingness_minor,currency,variant,purchase_intent)
  ON reissue_engine.demand TO :"runtime_role";
GRANT SELECT ON reissue_engine.public_archives,reissue_engine.public_products,reissue_engine.public_campaigns TO :"runtime_role";
GRANT EXECUTE ON FUNCTION reissue_engine.verified_actor(),reissue_engine.is_admin(),reissue_engine.member_role(bigint),
  reissue_engine.can_read(bigint),reissue_engine.can_edit(bigint),reissue_engine.accept_invitation(text),
  reissue_engine.provisioning_owner(text),reissue_engine.claim_workspace(bigint),reissue_engine.lock_own_signal(bigint,uuid),
  reissue_engine.product_intelligence(bigint,bigint,uuid),
  reissue_engine.product_verified_summary(bigint,bigint),reissue_engine.brand_intelligence(bigint),
  reissue_engine.popular_products(bigint,integer,bigint,integer),reissue_engine.verified_sample(bigint,bigint,uuid),
  reissue_engine.valid_product_transition(text,text) TO :"runtime_role";
COMMIT;
