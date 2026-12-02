ALTER TABLE public.product_records ADD COLUMN release_date date;
ALTER TABLE public.product_records ADD CONSTRAINT product_release_date_chronology CHECK (
  release_date IS NULL OR (
    extract(year FROM release_date) BETWEEN 1000 AND 2100
    AND release_year IS NOT DISTINCT FROM extract(year FROM release_date)::integer
    AND (discontinued_year IS NULL OR extract(year FROM release_date)<=discontinued_year)
    AND (discontinuation_date IS NULL OR release_date<=discontinuation_date)
  )
);

-- The existing identity key still detects exact matches against legacy records.
CREATE UNIQUE INDEX engine_normalized_product_identity ON public.product_records (
  brand_id,
  (btrim(regexp_replace(public.archive_fold(name),'[^[:alnum:]]+',' ','g'))),
  (btrim(regexp_replace(public.archive_fold(coalesce(model,'')),'[^[:alnum:]]+',' ','g')))
) WHERE engine_managed;

ALTER TABLE reissue_engine.product_controls DROP CONSTRAINT product_controls_exclusions_check;
ALTER TABLE reissue_engine.product_controls ADD CONSTRAINT product_controls_exclusions_check CHECK (
  exclusions <@ ARRAY['permanent_exclusivity','unavailable_ip','unresolved_safety','manufacturing_impossible','unresolved_regulatory']
);
ALTER TABLE reissue_engine.outcomes ADD COLUMN campaign_expenses_minor bigint;
ALTER TABLE reissue_engine.outcomes ADD COLUMN covers_all_campaign_costs boolean NOT NULL DEFAULT false;
ALTER TABLE reissue_engine.outcomes ADD CONSTRAINT engine_outcome_expenses CHECK (
  (campaign_expenses_minor IS NULL OR campaign_expenses_minor BETWEEN 0 AND 1000000000000000)
  AND (NOT covers_all_campaign_costs OR campaign_expenses_minor IS NOT NULL)
);
CREATE INDEX engine_outcomes_full_run ON reissue_engine.outcomes(campaign_id,period_end DESC,id DESC)
  WHERE covers_full_run AND status<>'rejected';

CREATE OR REPLACE VIEW reissue_engine.public_products WITH (security_barrier=true) AS
SELECT p.id,p.slug,p.name,p.description,p.brand_id,b.slug brand_slug,b.name brand_name,
       c.slug category,p.release_year,p.colours,p.materials,p.variants,x.sizes,x.authorized_image_url,
       x.lifecycle,x.archive AND w.archive_enabled AS archive,x.discover,x.embedded,
       to_tsvector('simple'::regconfig,p.name || ' ' || p.description) AS search_document,
       p.release_date::text,p.history
FROM public.product_records p JOIN reissue_engine.product_controls x ON x.product_id=p.id
JOIN public.brands b ON b.id=p.brand_id JOIN public.categories c ON c.id=p.category_id
JOIN reissue_engine.workspaces w ON w.brand_id=p.brand_id
WHERE p.engine_managed AND NOT p.demo AND p.deleted_at IS NULL AND
  (x.discover OR x.embedded OR (x.archive AND w.archive_enabled));

-- Require publication to be withdrawn before changing material content or
-- provenance through the database role. The API does both in one transaction.
CREATE FUNCTION reissue_engine.guard_published_product_edit() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE published boolean;
BEGIN
  IF NOT OLD.engine_managed OR NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
  SELECT archive OR discover OR embedded INTO published
  FROM reissue_engine.product_controls WHERE product_id=OLD.id FOR NO KEY UPDATE;
  IF published THEN RAISE check_violation USING MESSAGE='Withdraw publication before editing product content'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER engine_published_product_edit BEFORE UPDATE ON public.product_records
FOR EACH ROW EXECUTE FUNCTION reissue_engine.guard_published_product_edit();

CREATE FUNCTION reissue_engine.guard_published_evidence_edit() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF (NEW.archive OR NEW.discover OR NEW.embedded)
    AND (NEW.source_kind,NEW.source_reference,NEW.source_rights,NEW.source_retrieved_on,NEW.authorized_image_url,
         NEW.sizes,NEW.specs,NEW.discontinuation_reason) IS DISTINCT FROM
        (OLD.source_kind,OLD.source_reference,OLD.source_rights,OLD.source_retrieved_on,OLD.authorized_image_url,
         OLD.sizes,OLD.specs,OLD.discontinuation_reason)
  THEN RAISE check_violation USING MESSAGE='Withdraw publication before editing product evidence'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER engine_published_evidence_edit BEFORE UPDATE ON reissue_engine.product_controls
FOR EACH ROW EXECUTE FUNCTION reissue_engine.guard_published_evidence_edit();

ALTER POLICY engine_outcome_review ON reissue_engine.outcomes
USING ((SELECT reissue_engine.is_admin()) AND status='brand_reported'
  AND reissue_engine.member_role(brand_id) IS NULL AND reported_by IS DISTINCT FROM (SELECT reissue_engine.verified_actor()));

REVOKE EXECUTE ON FUNCTION reissue_engine.guard_published_product_edit(),reissue_engine.guard_published_evidence_edit() FROM PUBLIC;
