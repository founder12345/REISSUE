CREATE FUNCTION reissue_engine.valid_product_transition(previous_state text,next_state text)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path='' AS $$
  SELECT
    (previous_state='Draft' AND next_state IN ('R1','RX')) OR
    (previous_state='R1' AND next_state IN ('R2','RX')) OR
    (previous_state='R2' AND next_state IN ('R1','R3','RX')) OR
    (previous_state='R3' AND next_state IN ('R2','R4','RX')) OR
    (previous_state='R4' AND next_state IN ('R3','R5','RX')) OR
    (previous_state='R5' AND next_state='RX') OR
    (previous_state='RX' AND next_state='Draft')
$$;
-- The guard is security invoker so the engine login needs this side-effect-free helper.
REVOKE EXECUTE ON FUNCTION reissue_engine.valid_product_transition(text,text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION reissue_engine.guard_product_lifecycle() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.lifecycle<>'Draft' THEN RAISE check_violation USING MESSAGE='Product must start in Draft'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.lifecycle=OLD.lifecycle THEN RETURN NEW; END IF;
  IF length(coalesce(NEW.decision_reason,''))<8 OR NOT reissue_engine.valid_product_transition(OLD.lifecycle,NEW.lifecycle)
  THEN RAISE check_violation USING MESSAGE='Invalid product lifecycle transition'; END IF;
  IF NEW.lifecycle='RX' AND cardinality(NEW.exclusions)=0 AND NEW.feasibility<>'impossible' THEN
    RAISE check_violation USING MESSAGE='An eligibility exclusion is required';
  END IF;
  IF NEW.lifecycle='R1' AND NOT EXISTS (
    SELECT 1 FROM public.product_records WHERE id=NEW.product_id AND lifecycle_status='discontinued'
  ) THEN RAISE check_violation USING MESSAGE='Discontinuation must be confirmed'; END IF;
  RETURN NEW;
END $$;
