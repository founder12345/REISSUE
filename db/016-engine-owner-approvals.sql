CREATE FUNCTION reissue_engine.guard_publication_authority() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF reissue_engine.member_role(NEW.brand_id)='owner' THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND NEW.lifecycle='R4' AND NEW.lifecycle<>OLD.lifecycle THEN
    RAISE insufficient_privilege USING MESSAGE='Workspace owner approval is required';
  END IF;
  IF NEW.archive OR NEW.discover OR NEW.embedded THEN
    IF TG_OP='INSERT' OR (NEW.archive,NEW.discover,NEW.embedded,NEW.publication_evidence,NEW.published_at)
      IS DISTINCT FROM (OLD.archive,OLD.discover,OLD.embedded,OLD.publication_evidence,OLD.published_at) THEN
      RAISE insufficient_privilege USING MESSAGE='Workspace owner publication approval is required';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER engine_publication_authority BEFORE INSERT OR UPDATE ON reissue_engine.product_controls
FOR EACH ROW EXECUTE FUNCTION reissue_engine.guard_publication_authority();

CREATE FUNCTION reissue_engine.guard_production_authority() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF NEW.status='closed' AND NEW.decision='produce' AND NEW.status<>OLD.status
    AND reissue_engine.member_role(NEW.brand_id) IS DISTINCT FROM 'owner' THEN
    RAISE insufficient_privilege USING MESSAGE='Workspace owner production approval is required';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER engine_production_authority BEFORE UPDATE ON reissue_engine.campaigns
FOR EACH ROW EXECUTE FUNCTION reissue_engine.guard_production_authority();

REVOKE EXECUTE ON FUNCTION reissue_engine.guard_publication_authority(),reissue_engine.guard_production_authority() FROM PUBLIC;
