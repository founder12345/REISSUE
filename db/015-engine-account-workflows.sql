-- An owner previously approved by the community archive can open the same
-- brand's Engine workspace. Existing workspaces require an Engine invitation.
CREATE FUNCTION reissue_engine.claim_workspace(target_brand bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid := reissue_engine.verified_actor();
BEGIN
  IF actor IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.brand_members
    WHERE brand_id=target_brand AND user_id=actor
  ) THEN RETURN false; END IF;
  INSERT INTO reissue_engine.workspaces(brand_id) VALUES(target_brand);
  INSERT INTO reissue_engine.members(brand_id,user_id,role) VALUES(target_brand,actor,'owner');
  RETURN true;
END $$;
REVOKE EXECUTE ON FUNCTION reissue_engine.claim_workspace(bigint) FROM PUBLIC;

DROP TRIGGER engine_demand_validation ON reissue_engine.demand;
CREATE TRIGGER engine_demand_validation BEFORE INSERT OR UPDATE ON reissue_engine.demand
FOR EACH ROW EXECUTE FUNCTION reissue_engine.guard_demand();

CREATE INDEX engine_demand_retention ON reissue_engine.demand(created_at);
CREATE INDEX engine_invites_retention ON reissue_engine.invitations(expires_at);

CREATE FUNCTION reissue_engine.lock_own_signal(target_product bigint,target_scope uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid := reissue_engine.verified_actor();
BEGIN
  IF actor IS NULL OR NOT EXISTS (
    SELECT 1 FROM reissue_engine.demand
    WHERE product_id=target_product AND scope=target_scope AND user_id=actor
  ) THEN RETURN false; END IF;
  PERFORM 1 FROM reissue_engine.product_controls WHERE product_id=target_product FOR SHARE;
  RETURN FOUND;
END $$;
REVOKE EXECUTE ON FUNCTION reissue_engine.lock_own_signal(bigint,uuid) FROM PUBLIC;
