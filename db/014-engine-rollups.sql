-- Product counts are maintained transactionally across repeated campaign
-- requests and account erasure. Only aggregate functions can read these tables.
CREATE TABLE reissue_engine.demand_presence (
  product_id bigint NOT NULL REFERENCES reissue_engine.product_controls ON DELETE CASCADE,
  user_id uuid NOT NULL,
  references_count integer NOT NULL CHECK (references_count>=0),
  PRIMARY KEY (product_id,user_id)
);
CREATE INDEX engine_demand_presence_user ON reissue_engine.demand_presence(user_id);
CREATE TABLE reissue_engine.demand_totals (
  product_id bigint PRIMARY KEY REFERENCES reissue_engine.product_controls ON DELETE CASCADE,
  verified_requests integer NOT NULL CHECK (verified_requests>=0)
);
ALTER TABLE reissue_engine.demand_presence ENABLE ROW LEVEL SECURITY;
ALTER TABLE reissue_engine.demand_totals ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION reissue_engine.maintain_demand_totals() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE left_count integer;
BEGIN
  IF TG_OP='INSERT' THEN
    INSERT INTO reissue_engine.demand_presence(product_id,user_id,references_count)
    VALUES(NEW.product_id,NEW.user_id,1)
    ON CONFLICT(product_id,user_id) DO UPDATE SET references_count=reissue_engine.demand_presence.references_count+1
    RETURNING references_count INTO left_count;
    IF left_count=1 THEN
      INSERT INTO reissue_engine.demand_totals(product_id,verified_requests) VALUES(NEW.product_id,1)
      ON CONFLICT(product_id) DO UPDATE SET verified_requests=reissue_engine.demand_totals.verified_requests+1;
    END IF;
  ELSE
    UPDATE reissue_engine.demand_presence SET references_count=references_count-1
    WHERE product_id=OLD.product_id AND user_id=OLD.user_id RETURNING references_count INTO left_count;
    IF left_count=0 THEN
      DELETE FROM reissue_engine.demand_presence WHERE product_id=OLD.product_id AND user_id=OLD.user_id;
      UPDATE reissue_engine.demand_totals SET verified_requests=verified_requests-1 WHERE product_id=OLD.product_id;
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER engine_demand_totals AFTER INSERT OR DELETE ON reissue_engine.demand FOR EACH ROW
EXECUTE FUNCTION reissue_engine.maintain_demand_totals();

-- Profile erasure cascades to demand and the demand trigger removes presence.
INSERT INTO reissue_engine.demand_presence(product_id,user_id,references_count)
SELECT product_id,user_id,count(*)::int FROM reissue_engine.demand GROUP BY product_id,user_id;
INSERT INTO reissue_engine.demand_totals(product_id,verified_requests)
SELECT product_id,count(*)::int FROM reissue_engine.demand_presence GROUP BY product_id;

CREATE FUNCTION reissue_engine.product_verified_summary(target_brand bigint,target_product bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object(
    'sampleSize',CASE WHEN total=0 OR total>=5 THEN total END,
    'confidence',CASE WHEN total=0 THEN 'empty' WHEN total<5 THEN 'suppressed'
      WHEN total<30 THEN 'limited' ELSE 'observational' END
  )
  FROM (
    SELECT coalesce(t.verified_requests,0) AS total FROM reissue_engine.product_controls p
    LEFT JOIN reissue_engine.demand_totals t ON t.product_id=p.product_id
    WHERE p.product_id=target_product AND p.brand_id=target_brand AND reissue_engine.can_read(target_brand)
  ) summary
$$;

REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA reissue_engine FROM PUBLIC;
