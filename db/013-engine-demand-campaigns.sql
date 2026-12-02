CREATE TABLE reissue_engine.campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() CHECK (id<>'00000000-0000-0000-0000-000000000000'),
  brand_id bigint NOT NULL REFERENCES reissue_engine.workspaces,
  product_id bigint NOT NULL REFERENCES reissue_engine.product_controls,
  FOREIGN KEY (brand_id,product_id) REFERENCES public.product_records(brand_id,id),
  UNIQUE (brand_id,id),
  UNIQUE (product_id,id),
  title text NOT NULL CHECK (length(title) BETWEEN 2 AND 120),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','paused','closed')),
  opens_at timestamptz NOT NULL,
  closes_at timestamptz NOT NULL CHECK (closes_at>opens_at),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  price_minor integer NOT NULL CHECK (price_minor BETWEEN 1 AND 100000000),
  variants text[] NOT NULL DEFAULT '{}',
  production_requirements jsonb NOT NULL CHECK (jsonb_typeof(production_requirements)='object'),
  decision text CHECK (decision IN ('produce','decline','defer')),
  decision_reason text,
  closing_sample_size integer CHECK (closing_sample_size=0 OR closing_sample_size>=5),
  scenario_snapshot jsonb CHECK (jsonb_typeof(scenario_snapshot)='object'),
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status<>'closed' OR (decision IS NOT NULL AND length(coalesce(decision_reason,''))>=8 AND closed_at IS NOT NULL))
);
CREATE INDEX engine_campaign_brand ON reissue_engine.campaigns(brand_id,id DESC);
CREATE INDEX engine_campaign_product ON reissue_engine.campaigns(product_id,created_at DESC);
CREATE UNIQUE INDEX engine_one_running_campaign ON reissue_engine.campaigns(product_id) WHERE status IN ('active','paused');
ALTER TABLE reissue_engine.campaigns ENABLE ROW LEVEL SECURITY;
CREATE POLICY engine_campaign_read ON reissue_engine.campaigns FOR SELECT USING (reissue_engine.can_read(brand_id));
CREATE POLICY engine_campaign_create ON reissue_engine.campaigns FOR INSERT WITH CHECK (reissue_engine.can_edit(brand_id));
CREATE POLICY engine_campaign_update ON reissue_engine.campaigns FOR UPDATE
  USING (reissue_engine.can_edit(brand_id)) WITH CHECK (reissue_engine.can_edit(brand_id));

CREATE FUNCTION reissue_engine.guard_campaign() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE product reissue_engine.product_controls;
BEGIN
  SELECT * INTO product FROM reissue_engine.product_controls WHERE product_id=NEW.product_id FOR NO KEY UPDATE;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'draft' OR product.lifecycle NOT IN ('R1','R2','R3','R4') THEN
      RAISE check_violation USING MESSAGE='An eligible product is required for a draft campaign';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status<>'draft' AND (NEW.title,NEW.currency,NEW.price_minor,NEW.variants,NEW.opens_at,NEW.closes_at,NEW.production_requirements)
      IS DISTINCT FROM (OLD.title,OLD.currency,OLD.price_minor,OLD.variants,OLD.opens_at,OLD.closes_at,OLD.production_requirements) THEN
    RAISE check_violation USING MESSAGE='Live campaign terms are fixed';
  END IF;
  IF (OLD.status='closed' AND NEW IS DISTINCT FROM OLD) OR (NEW.status<>OLD.status AND NOT (
    (OLD.status IN ('draft','paused') AND NEW.status='active') OR
    (OLD.status='active' AND NEW.status='paused') OR
    (OLD.status IN ('active','paused') AND NEW.status='closed')
  )) THEN RAISE check_violation USING MESSAGE='Invalid campaign transition'; END IF;
  IF NEW.status='active' AND (product.lifecycle<>'R2' OR NOT (product.discover OR product.embedded OR (product.archive AND EXISTS (
      SELECT 1 FROM reissue_engine.workspaces WHERE brand_id=product.brand_id AND archive_enabled)))
    OR NEW.closes_at<=now()) THEN
    RAISE check_violation USING MESSAGE='An authorized R2 product and future close time are required';
  END IF;
  IF NEW.status='closed' AND NEW.decision='produce' AND product.lifecycle<>'R4' THEN
    RAISE check_violation USING MESSAGE='Brand production approval is required';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER engine_campaign_lifecycle BEFORE INSERT OR UPDATE ON reissue_engine.campaigns
FOR EACH ROW EXECUTE FUNCTION reissue_engine.guard_campaign();

CREATE VIEW reissue_engine.public_campaigns WITH (security_barrier=true) AS
SELECT c.id,c.product_id,c.title,c.opens_at,c.closes_at,c.currency,c.price_minor,c.variants
FROM reissue_engine.campaigns c JOIN reissue_engine.public_products p ON p.id=c.product_id AND p.lifecycle='R2' WHERE c.status='active' AND opens_at<=now() AND now()<closes_at;

CREATE TABLE reissue_engine.demand (
  product_id bigint NOT NULL REFERENCES reissue_engine.product_controls ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,
  campaign_id uuid,
  scope uuid GENERATED ALWAYS AS (coalesce(campaign_id,'00000000-0000-0000-0000-000000000000')) STORED,
  FOREIGN KEY (product_id,campaign_id) REFERENCES reissue_engine.campaigns(product_id,id),
  source text NOT NULL CHECK (source IN ('discover','archive','embedded')),
  source_brand_slug text,
  CHECK ((source='discover')=(source_brand_slug IS NULL)),
  willingness_minor integer CHECK (willingness_minor BETWEEN 0 AND 100000000),
  currency text CHECK (currency ~ '^[A-Z]{3}$'),
  CHECK ((willingness_minor IS NULL)=(currency IS NULL)),
  variant text,
  purchase_intent text CHECK (purchase_intent IN ('considering','likely','very_likely')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id,user_id,scope)
);
CREATE INDEX engine_demand_user ON reissue_engine.demand(user_id,product_id DESC,scope DESC);
CREATE INDEX engine_demand_window ON reissue_engine.demand(product_id,created_at DESC);
CREATE INDEX engine_demand_campaign ON reissue_engine.demand(campaign_id,user_id) WHERE campaign_id IS NOT NULL;
ALTER TABLE reissue_engine.demand ENABLE ROW LEVEL SECURITY;
CREATE POLICY engine_demand_own ON reissue_engine.demand
  USING (user_id=(SELECT reissue_engine.verified_actor()))
  WITH CHECK (user_id=(SELECT reissue_engine.verified_actor()));

CREATE FUNCTION reissue_engine.guard_demand() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE product reissue_engine.public_products; campaign reissue_engine.campaigns;
BEGIN
  IF NEW.user_id IS DISTINCT FROM reissue_engine.verified_actor() THEN
    RAISE insufficient_privilege USING MESSAGE='Verified account required';
  END IF;
  -- Match the lock order of product and campaign updates.
  PERFORM 1 FROM reissue_engine.product_controls WHERE product_id=NEW.product_id FOR SHARE;
  PERFORM 1 FROM reissue_engine.workspaces w JOIN reissue_engine.product_controls p ON p.brand_id=w.brand_id
    WHERE p.product_id=NEW.product_id FOR SHARE OF w;
  SELECT * INTO product FROM reissue_engine.public_products WHERE id=NEW.product_id;
  IF NOT FOUND OR product.lifecycle NOT IN ('R1','R2') OR NOT (
    (NEW.source='discover' AND product.discover) OR
    (NEW.source='archive' AND product.archive AND NEW.source_brand_slug=product.brand_slug) OR
    (NEW.source='embedded' AND product.embedded AND NEW.source_brand_slug=product.brand_slug)
  ) THEN RAISE no_data_found USING MESSAGE='Product unavailable for this source'; END IF;
  IF NEW.campaign_id IS NOT NULL THEN
    SELECT * INTO campaign FROM reissue_engine.campaigns WHERE id=NEW.campaign_id AND product_id=NEW.product_id FOR SHARE;
    IF NOT FOUND OR campaign.status<>'active' OR product.lifecycle<>'R2'
      OR NOT (campaign.opens_at<=now() AND now()<campaign.closes_at) THEN
      RAISE no_data_found USING MESSAGE='Campaign unavailable';
    END IF;
    IF (NEW.currency IS NOT NULL AND NEW.currency<>campaign.currency)
      OR (NEW.variant IS NOT NULL AND NOT NEW.variant=ANY(campaign.variants)) THEN
      RAISE check_violation USING MESSAGE='Campaign preferences do not match its published terms';
    END IF;
  ELSIF NEW.variant IS NOT NULL AND NOT NEW.variant=ANY(product.variants) THEN
    RAISE check_violation USING MESSAGE='Unknown product variant';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER engine_demand_validation BEFORE INSERT ON reissue_engine.demand
FOR EACH ROW EXECUTE FUNCTION reissue_engine.guard_demand();

CREATE TABLE reissue_engine.outcomes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id bigint NOT NULL REFERENCES reissue_engine.workspaces,
  campaign_id uuid NOT NULL,
  FOREIGN KEY (brand_id,campaign_id) REFERENCES reissue_engine.campaigns(brand_id,id),
  period_start date NOT NULL,
  period_end date NOT NULL CHECK (period_end>=period_start),
  covers_full_run boolean NOT NULL DEFAULT false,
  units_manufactured integer NOT NULL CHECK (units_manufactured BETWEEN 0 AND 10000000),
  units_sold integer NOT NULL CHECK (units_sold BETWEEN 0 AND units_manufactured),
  returns integer CHECK (returns BETWEEN 0 AND units_sold),
  net_revenue_minor bigint NOT NULL CHECK (net_revenue_minor BETWEEN 0 AND 1000000000000000),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  source text NOT NULL CHECK (length(source) BETWEEN 8 AND 1200),
  matched_requests integer CHECK (matched_requests BETWEEN 5 AND 10000000),
  matched_buyers integer CHECK (matched_buyers BETWEEN 0 AND least(units_sold,matched_requests)),
  cohort_evidence text,
  CHECK ((matched_requests IS NULL AND matched_buyers IS NULL AND cohort_evidence IS NULL) OR
         (matched_requests IS NOT NULL AND matched_buyers IS NOT NULL AND length(coalesce(cohort_evidence,''))>=8)),
  status text NOT NULL DEFAULT 'brand_reported' CHECK (status IN ('brand_reported','independently_verified','rejected')),
  reported_by uuid REFERENCES public.profiles ON DELETE SET NULL,
  reviewed_by uuid REFERENCES public.profiles ON DELETE SET NULL,
  review_evidence text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (campaign_id,period_start,period_end)
);
CREATE INDEX engine_outcomes_campaign ON reissue_engine.outcomes(brand_id,campaign_id,id DESC);
ALTER TABLE reissue_engine.outcomes ENABLE ROW LEVEL SECURITY;
CREATE POLICY engine_outcome_read ON reissue_engine.outcomes FOR SELECT USING (reissue_engine.can_read(brand_id));
CREATE POLICY engine_outcome_file ON reissue_engine.outcomes FOR INSERT WITH CHECK (reissue_engine.can_edit(brand_id) AND status='brand_reported'
  AND reported_by=(SELECT reissue_engine.verified_actor()) AND reviewed_by IS NULL AND review_evidence IS NULL);
CREATE POLICY engine_outcome_review ON reissue_engine.outcomes FOR UPDATE
  USING ((SELECT reissue_engine.is_admin()) AND status='brand_reported' AND reissue_engine.member_role(brand_id) IS NULL)
  WITH CHECK ((SELECT reissue_engine.is_admin()) AND status<>'brand_reported' AND reviewed_by=(SELECT reissue_engine.verified_actor())
  AND length(coalesce(review_evidence,''))>=8);

CREATE FUNCTION reissue_engine.guard_outcome() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE campaign reissue_engine.campaigns;
BEGIN
  SELECT * INTO campaign FROM reissue_engine.campaigns WHERE id=NEW.campaign_id;
  IF campaign.status IS DISTINCT FROM 'closed' OR campaign.decision IS DISTINCT FROM 'produce' OR NEW.currency<>campaign.currency
    OR NEW.period_start<(campaign.closed_at AT TIME ZONE 'UTC')::date OR NEW.period_end>(now() AT TIME ZONE 'UTC')::date THEN
    RAISE check_violation USING MESSAGE='Outcome must match a closed production campaign and elapsed reporting period';
  END IF;
  IF NEW.matched_requests IS NOT NULL AND
    (campaign.closing_sample_size IS NULL OR NEW.matched_requests>campaign.closing_sample_size) THEN
    RAISE check_violation USING MESSAGE='Matched cohort exceeds the verified closing sample';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER engine_outcome_validation BEFORE INSERT ON reissue_engine.outcomes
FOR EACH ROW EXECUTE FUNCTION reissue_engine.guard_outcome();

CREATE FUNCTION reissue_engine.guard_successful_reissue() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF NEW.lifecycle='R5' AND OLD.lifecycle<>'R5' AND NOT EXISTS (
    SELECT 1 FROM reissue_engine.campaigns c JOIN reissue_engine.outcomes o ON c.id=o.campaign_id
    WHERE c.product_id=NEW.product_id AND o.status='independently_verified' AND o.units_manufactured>0 AND o.units_sold>0
  ) THEN RAISE check_violation USING MESSAGE='Independently reviewed commercial evidence is required'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER engine_successful_reissue BEFORE UPDATE ON reissue_engine.product_controls
FOR EACH ROW EXECUTE FUNCTION reissue_engine.guard_successful_reissue();

-- Brand callers receive only aggregates. Consumer IDs remain in the demand table.
CREATE FUNCTION reissue_engine.product_intelligence(target_brand bigint,target_product bigint,target_campaign uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
  IF NOT reissue_engine.can_read(target_brand) OR NOT EXISTS (
    SELECT 1 FROM reissue_engine.product_controls WHERE brand_id=target_brand AND product_id=target_product
  ) OR (target_campaign IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM reissue_engine.campaigns WHERE brand_id=target_brand AND product_id=target_product AND id=target_campaign
  )) THEN RETURN NULL; END IF;
  WITH signals AS MATERIALIZED (
    SELECT user_id,source,willingness_minor,currency,variant,purchase_intent,created_at,campaign_id
    FROM reissue_engine.demand WHERE product_id=target_product AND (target_campaign IS NULL OR campaign_id=target_campaign)
  ), unique_requests AS MATERIALIZED (
    SELECT DISTINCT ON (user_id) * FROM signals ORDER BY user_id,created_at,campaign_id NULLS FIRST
  ), counts AS (
    SELECT count(*)::int AS total,
      count(*) FILTER(WHERE created_at>=now()-interval '30 days')::int AS recent,
      count(*) FILTER(WHERE created_at>=now()-interval '60 days' AND created_at<now()-interval '30 days')::int AS previous
    FROM unique_requests
  ), source_bins AS (
    SELECT source,count(*)::int AS count FROM unique_requests GROUP BY source HAVING count(*)>=5
  ), price_bins AS (
    SELECT currency,(willingness_minor/500)*500 AS lower_minor,count(*)::int AS count
    FROM unique_requests WHERE willingness_minor IS NOT NULL GROUP BY 1,2 HAVING count(*)>=5
  ), variant_bins AS (
    SELECT variant,count(*)::int AS count FROM unique_requests WHERE variant IS NOT NULL GROUP BY variant HAVING count(*)>=5
  ), intent_bins AS (
    SELECT purchase_intent,count(*)::int AS count FROM unique_requests WHERE purchase_intent IS NOT NULL
    GROUP BY purchase_intent HAVING count(*)>=5
  ), trend_bins AS (
    SELECT date_trunc('week',created_at AT TIME ZONE 'UTC')::date AS week,count(*)::int AS count FROM unique_requests
    WHERE created_at>=date_trunc('week',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'-interval '84 days'
    GROUP BY 1 HAVING count(*)>=5
  )
  SELECT jsonb_build_object('sampleSize',CASE WHEN total=0 OR total>=5 THEN total END,
    'recent30Days',CASE WHEN total>=5 AND (recent=0 OR recent>=5) AND (total-recent=0 OR total-recent>=5) THEN recent END,
    'previous30Days',CASE WHEN total>=5 AND (previous=0 OR previous>=5) AND (total-previous=0 OR total-previous>=5) THEN previous END,
    'sources',coalesce((SELECT jsonb_agg(s ORDER BY source) FROM source_bins s
       WHERE total-count=0 OR total-count>=5),'[]'),
    'prices',coalesce((SELECT jsonb_agg(p ORDER BY currency,lower_minor) FROM price_bins p
       WHERE total-count=0 OR total-count>=5),'[]'),
    'variants',coalesce((SELECT jsonb_agg(v ORDER BY variant) FROM variant_bins v
       WHERE total-count=0 OR total-count>=5),'[]'),
    'purchaseIntent',coalesce((SELECT jsonb_agg(i ORDER BY purchase_intent) FROM intent_bins i
       WHERE total-count=0 OR total-count>=5),'[]'),
    'trends',coalesce((SELECT jsonb_agg(t ORDER BY week) FROM trend_bins t
       WHERE total-count=0 OR total-count>=5),'[]'),
    'confidence',CASE WHEN total=0 THEN 'empty' WHEN total<5 THEN 'suppressed' WHEN total<30 THEN 'limited' ELSE 'observational' END
  ) INTO result FROM counts;
  RETURN result;
END $$;

REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA reissue_engine FROM PUBLIC;
