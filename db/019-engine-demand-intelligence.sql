-- Store one representative of each active account per reporting scope.
-- Raw demand remains the source of truth. These internal tables have no runtime grants.
CREATE TYPE reissue_engine.demand_observation AS (
  observed_at timestamptz, source text, willingness_minor integer,
  currency text, variant text, purchase_intent text
);
CREATE TABLE reissue_engine.demand_scope_first (
  brand_id bigint NOT NULL REFERENCES reissue_engine.workspaces ON DELETE CASCADE,
  scope_kind text NOT NULL CHECK (scope_kind IN ('brand','product','campaign')),
  scope_id text NOT NULL,
  user_id uuid NOT NULL,
  observation reissue_engine.demand_observation NOT NULL,
  PRIMARY KEY (brand_id,scope_kind,scope_id,user_id)
);
CREATE INDEX engine_demand_scope_first_lookup
  ON reissue_engine.demand_scope_first(scope_id,user_id) WHERE scope_kind='product';
ALTER TABLE reissue_engine.demand_scope_first ENABLE ROW LEVEL SECURITY;
CREATE TABLE reissue_engine.demand_buckets (
  brand_id bigint NOT NULL REFERENCES reissue_engine.workspaces ON DELETE CASCADE,
  scope_kind text NOT NULL CHECK (scope_kind IN ('brand','product','campaign')),
  scope_id text NOT NULL,
  dimension text NOT NULL CHECK (dimension IN ('day','source','origin','price','priced_intent','variant','intent')),
  label text NOT NULL,
  count integer NOT NULL CHECK (count>=0),
  PRIMARY KEY (brand_id,scope_kind,scope_id,dimension,label)
);
ALTER TABLE reissue_engine.demand_buckets ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION reissue_engine.demand_dimensions(observation reissue_engine.demand_observation)
RETURNS TABLE(dimension text,label text)
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT v.dimension,v.label FROM (VALUES
    ('day',to_char(observation.observed_at AT TIME ZONE 'UTC','YYYY-MM-DD')),
    ('source',observation.source),
    ('origin',CASE WHEN observation.source='discover' THEN 'reissue' WHEN observation.source IS NOT NULL THEN 'brand' END),
    ('price',observation.currency||':'||((observation.willingness_minor/500)*500)::text),
    ('priced_intent',CASE WHEN observation.purchase_intent IN ('likely','very_likely')
      THEN observation.currency||':'||((observation.willingness_minor/500)*500)::text END),
    ('variant',observation.variant),
    ('intent',observation.purchase_intent)
  ) AS v(dimension,label) WHERE v.label IS NOT NULL
$$;

CREATE FUNCTION reissue_engine.adjust_demand_scope(
  target_brand bigint,kind text,key text,actor uuid,next_observation reissue_engine.demand_observation
) RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE previous reissue_engine.demand_observation; change record;
BEGIN
  SELECT (f.observation).* INTO previous
  FROM reissue_engine.demand_scope_first f
  WHERE (f.brand_id,f.scope_kind,f.scope_id,f.user_id)=(target_brand,kind,key,actor);
  IF previous IS NOT DISTINCT FROM next_observation THEN RETURN; END IF;
  IF next_observation.observed_at IS NULL THEN
    DELETE FROM reissue_engine.demand_scope_first f
    WHERE (f.brand_id,f.scope_kind,f.scope_id,f.user_id)=(target_brand,kind,key,actor);
  ELSE
    INSERT INTO reissue_engine.demand_scope_first VALUES(target_brand,kind,key,actor,next_observation)
    ON CONFLICT(brand_id,scope_kind,scope_id,user_id) DO UPDATE SET observation=excluded.observation;
  END IF;

  FOR change IN
    SELECT dimension,label,sum(delta)::int AS delta FROM (
      SELECT d.*,-1 AS delta FROM reissue_engine.demand_dimensions(previous) d
      UNION ALL SELECT d.*,1 FROM reissue_engine.demand_dimensions(next_observation) d
    ) differences GROUP BY dimension,label HAVING sum(delta)<>0 ORDER BY dimension,label
  LOOP
    IF change.delta=1 THEN
      INSERT INTO reissue_engine.demand_buckets VALUES(target_brand,kind,key,change.dimension,change.label,1)
      ON CONFLICT(brand_id,scope_kind,scope_id,dimension,label) DO UPDATE
        SET count=reissue_engine.demand_buckets.count+1;
    ELSE
      UPDATE reissue_engine.demand_buckets b SET count=count-1
      WHERE (b.brand_id,b.scope_kind,b.scope_id,b.dimension,b.label)=(target_brand,kind,key,change.dimension,change.label);
      IF NOT FOUND THEN RAISE EXCEPTION 'Missing demand aggregate'; END IF;
      DELETE FROM reissue_engine.demand_buckets b WHERE count=0 AND
        (b.brand_id,b.scope_kind,b.scope_id,b.dimension,b.label)=(target_brand,kind,key,change.dimension,change.label);
    END IF;
  END LOOP;
END $$;

CREATE FUNCTION reissue_engine.reconcile_demand_intelligence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE signal reissue_engine.demand := CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
  tenant bigint; observation reissue_engine.demand_observation;
BEGIN
  -- The product ID and tenant are immutable. Use the canonical product during
  -- product-control cascades, when the control row may already be gone.
  SELECT brand_id INTO tenant FROM public.product_records WHERE id=signal.product_id;
  IF tenant IS NULL THEN
    SELECT brand_id INTO tenant FROM reissue_engine.demand_scope_first
    WHERE scope_kind='product' AND scope_id=signal.product_id::text AND user_id=signal.user_id;
  END IF;
  IF tenant IS NULL THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('reissue:demand:'||tenant||':'||signal.user_id,0));
  SELECT d.created_at,d.source,d.willingness_minor,d.currency,d.variant,d.purchase_intent INTO observation
  FROM reissue_engine.demand d JOIN reissue_engine.product_controls p ON p.product_id=d.product_id
  WHERE d.user_id=signal.user_id AND p.brand_id=tenant
  ORDER BY d.created_at,d.product_id,d.scope LIMIT 1;
  PERFORM reissue_engine.adjust_demand_scope(tenant,'brand',tenant::text,signal.user_id,observation);

  SELECT d.created_at,d.source,d.willingness_minor,d.currency,d.variant,d.purchase_intent INTO observation
  FROM reissue_engine.demand d WHERE (d.product_id,d.user_id)=(signal.product_id,signal.user_id)
  ORDER BY d.created_at,d.scope LIMIT 1;
  PERFORM reissue_engine.adjust_demand_scope(tenant,'product',signal.product_id::text,signal.user_id,observation);

  IF signal.campaign_id IS NOT NULL THEN
    IF TG_OP='DELETE' THEN observation:=NULL;
    ELSE observation:=ROW(NEW.created_at,NEW.source,NEW.willingness_minor,NEW.currency,NEW.variant,NEW.purchase_intent); END IF;
    PERFORM reissue_engine.adjust_demand_scope(tenant,'campaign',signal.campaign_id::text,signal.user_id,observation);
  END IF;
  RETURN NULL;
END $$;

-- Backfill and trigger activation share a write lock in the migration transaction.
LOCK TABLE reissue_engine.demand IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO reissue_engine.demand_scope_first
SELECT DISTINCT ON (p.brand_id,sc.kind,sc.id,d.user_id)
  p.brand_id,sc.kind,sc.id,d.user_id,
  ROW(d.created_at,d.source,d.willingness_minor,d.currency,d.variant,d.purchase_intent)::reissue_engine.demand_observation
FROM reissue_engine.demand d JOIN reissue_engine.product_controls p ON p.product_id=d.product_id
CROSS JOIN LATERAL (VALUES ('brand',p.brand_id::text),('product',d.product_id::text),('campaign',d.campaign_id::text)) sc(kind,id)
WHERE sc.id IS NOT NULL
ORDER BY p.brand_id,sc.kind,sc.id,d.user_id,d.created_at,d.product_id,d.scope;

INSERT INTO reissue_engine.demand_buckets
SELECT f.brand_id,f.scope_kind,f.scope_id,d.dimension,d.label,count(*)::int
FROM reissue_engine.demand_scope_first f CROSS JOIN LATERAL reissue_engine.demand_dimensions(f.observation) d
GROUP BY f.brand_id,f.scope_kind,f.scope_id,d.dimension,d.label;

CREATE TRIGGER engine_intelligence_reconcile AFTER INSERT OR UPDATE OR DELETE ON reissue_engine.demand
FOR EACH ROW EXECUTE FUNCTION reissue_engine.reconcile_demand_intelligence();

CREATE FUNCTION reissue_engine.visible_demand(bucket bigint,total bigint,allow_zero boolean DEFAULT true)
RETURNS bigint LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT CASE WHEN (bucket>=5 OR (allow_zero AND bucket=0)) AND (total-bucket=0 OR total-bucket>=5) THEN bucket END
$$;

CREATE FUNCTION reissue_engine.scope_intelligence(target_brand bigint,kind text,key text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  WITH clock AS (SELECT (now() AT TIME ZONE 'UTC')::date AS today),
  buckets AS MATERIALIZED (
    SELECT dimension,label,count FROM reissue_engine.demand_buckets,clock
    WHERE (brand_id,scope_kind,scope_id)=(target_brand,kind,key)
      AND dimension<>'day'
    UNION ALL
    SELECT dimension,label,count FROM reissue_engine.demand_buckets,clock
    WHERE (brand_id,scope_kind,scope_id,dimension)=(target_brand,kind,key,'day')
      AND label>=to_char(date_trunc('month',today::timestamp)-interval '11 months','YYYY-MM-DD')
  ), counts AS (
    SELECT coalesce(sum(count) FILTER(WHERE dimension='source'),0) total,
      coalesce(sum(count) FILTER(WHERE dimension='day' AND label>=to_char(today-30,'YYYY-MM-DD')
        AND label<to_char(today,'YYYY-MM-DD')),0) recent,
      coalesce(sum(count) FILTER(WHERE dimension='day' AND label>=to_char(today-60,'YYYY-MM-DD')
        AND label<to_char(today-30,'YYYY-MM-DD')),0) previous
    FROM buckets CROSS JOIN clock
  ), days AS MATERIALIZED (
    SELECT label::date AS day,count FROM buckets WHERE dimension='day'
  ), trends AS (
    SELECT grain,period,sum(count) AS count FROM days CROSS JOIN clock
    CROSS JOIN LATERAL (VALUES
      ('daily',day,today-29),
      ('weekly',date_trunc('week',day::timestamp)::date,date_trunc('week',today::timestamp)::date-84),
      ('monthly',date_trunc('month',day::timestamp)::date,(date_trunc('month',today::timestamp)-interval '11 months')::date)
    ) series(grain,period,start_date)
    WHERE period>=start_date GROUP BY grain,period
  ), shaped_trends AS (
    SELECT grain,jsonb_agg(jsonb_build_object('period',period,'count',count) ORDER BY period) AS bins
    FROM trends CROSS JOIN counts WHERE reissue_engine.visible_demand(count,total,false) IS NOT NULL GROUP BY grain
  ), visible_bins AS (
    SELECT dimension,label,count FROM buckets CROSS JOIN counts
    WHERE dimension NOT IN ('day','priced_intent') AND reissue_engine.visible_demand(count,total,false) IS NOT NULL
    UNION ALL
    SELECT d.dimension,d.label,d.count FROM buckets d JOIN buckets p ON p.dimension='price' AND p.label=d.label
    CROSS JOIN counts WHERE d.dimension='priced_intent' AND reissue_engine.visible_demand(d.count,total,false) IS NOT NULL
      AND reissue_engine.visible_demand(d.count,p.count,false) IS NOT NULL
      AND reissue_engine.visible_demand(p.count,total,false) IS NOT NULL
  ), windows AS (
    SELECT total,reissue_engine.visible_demand(recent,total) recent,reissue_engine.visible_demand(previous,total) previous
    FROM counts
  )
  SELECT jsonb_build_object(
    'sampleSize',reissue_engine.visible_demand(total,total),
    'recent30Days',CASE WHEN total>=5 THEN recent END,
    'previous30Days',CASE WHEN total>=5 THEN previous END,
    'growthRateBps',CASE WHEN previous>0 AND recent IS NOT NULL THEN round((recent-previous)*10000.0/previous) END,
    'sources',coalesce((SELECT jsonb_agg(jsonb_build_object('source',label,'count',count) ORDER BY label)
      FROM visible_bins WHERE dimension='source'),'[]'),
    'origins',coalesce((SELECT jsonb_agg(jsonb_build_object('origin',label,'count',count) ORDER BY label)
      FROM visible_bins WHERE dimension='origin'),'[]'),
    'prices',coalesce((SELECT jsonb_agg(jsonb_build_object('currency',split_part(label,':',1),'lower_minor',split_part(label,':',2)::int,
      'count',count) ORDER BY split_part(label,':',1),split_part(label,':',2)::int) FROM visible_bins WHERE dimension='price'),'[]'),
    'priceSpecificIntent',coalesce((SELECT jsonb_agg(jsonb_build_object('currency',split_part(label,':',1),'lower_minor',split_part(label,':',2)::int,
      'count',count) ORDER BY split_part(label,':',1),split_part(label,':',2)::int) FROM visible_bins WHERE dimension='priced_intent'),'[]'),
    'variants',coalesce((SELECT jsonb_agg(jsonb_build_object('variant',label,'count',count) ORDER BY label)
      FROM visible_bins WHERE dimension='variant'),'[]'),
    'purchaseIntent',coalesce((SELECT jsonb_agg(jsonb_build_object('purchase_intent',label,'count',count) ORDER BY label)
      FROM visible_bins WHERE dimension='intent'),'[]'),
    'trends',coalesce((SELECT jsonb_agg(jsonb_build_object('week',period,'count',count) ORDER BY period)
      FROM trends WHERE grain='weekly' AND reissue_engine.visible_demand(count,total,false) IS NOT NULL),'[]'),
    'trendSeries',jsonb_build_object(
      'daily',coalesce((SELECT bins FROM shaped_trends WHERE grain='daily'),'[]'),
      'weekly',coalesce((SELECT bins FROM shaped_trends WHERE grain='weekly'),'[]'),
      'monthly',coalesce((SELECT bins FROM shaped_trends WHERE grain='monthly'),'[]')),
    'confidence',CASE WHEN total=0 THEN 'empty' WHEN total<5 THEN 'suppressed' WHEN total<30 THEN 'limited' ELSE 'observational' END
  ) FROM windows
$$;

CREATE OR REPLACE FUNCTION reissue_engine.product_intelligence(target_brand bigint,target_product bigint,target_campaign uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF NOT reissue_engine.can_read(target_brand) OR NOT EXISTS (
    SELECT 1 FROM reissue_engine.product_controls WHERE brand_id=target_brand AND product_id=target_product
  ) OR (target_campaign IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM reissue_engine.campaigns WHERE brand_id=target_brand AND product_id=target_product AND id=target_campaign
  )) THEN RETURN NULL; END IF;
  IF target_campaign IS NULL THEN RETURN reissue_engine.scope_intelligence(target_brand,'product',target_product::text); END IF;
  RETURN reissue_engine.scope_intelligence(target_brand,'campaign',target_campaign::text);
END $$;

-- Closing a campaign and calculating scenarios only need the sample size.
CREATE FUNCTION reissue_engine.verified_sample(target_brand bigint,target_product bigint,target_campaign uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT CASE WHEN target_campaign IS NULL THEN reissue_engine.product_verified_summary(target_brand,target_product)
    ELSE (SELECT jsonb_build_object('sampleSize',reissue_engine.visible_demand(total,total)) FROM (
      SELECT coalesce(sum(count),0) total FROM reissue_engine.demand_buckets
      WHERE (brand_id,scope_kind,scope_id,dimension)=(target_brand,'campaign',target_campaign::text,'source')
    ) counts WHERE reissue_engine.can_read(target_brand) AND EXISTS (
      SELECT 1 FROM reissue_engine.campaigns WHERE brand_id=target_brand AND product_id=target_product AND id=target_campaign
    )) END
$$;

CREATE FUNCTION reissue_engine.brand_intelligence(target_brand bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT reissue_engine.scope_intelligence(target_brand,'brand',target_brand::text)
  WHERE reissue_engine.can_read(target_brand) AND EXISTS (
    SELECT 1 FROM reissue_engine.workspaces WHERE brand_id=target_brand
  )
$$;

CREATE FUNCTION reissue_engine.popular_products(target_brand bigint,after_score integer,after_id bigint,page_limit integer)
RETURNS TABLE(product_id bigint,name text,lifecycle text,verified_requests integer,rank_score integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT p.id,p.name,c.lifecycle,CASE WHEN n>=5 THEN n END,CASE WHEN n>=5 THEN n ELSE 0 END
  FROM reissue_engine.product_controls c JOIN public.product_records p ON p.id=c.product_id
  LEFT JOIN reissue_engine.demand_totals t ON t.product_id=p.id
  CROSS JOIN LATERAL (SELECT coalesce(t.verified_requests,0) n) total
  WHERE c.brand_id=target_brand AND reissue_engine.can_read(target_brand)
    AND (after_id IS NULL OR (CASE WHEN n>=5 THEN n ELSE 0 END,p.id)<(after_score,after_id))
  ORDER BY 5 DESC,p.id DESC LIMIT greatest(least(coalesce(page_limit,21),51),0)
$$;

REVOKE EXECUTE ON FUNCTION reissue_engine.demand_dimensions(reissue_engine.demand_observation),
  reissue_engine.adjust_demand_scope(bigint,text,text,uuid,reissue_engine.demand_observation),
  reissue_engine.reconcile_demand_intelligence(),reissue_engine.visible_demand(bigint,bigint,boolean),
  reissue_engine.scope_intelligence(bigint,text,text),reissue_engine.brand_intelligence(bigint),
  reissue_engine.verified_sample(bigint,bigint,uuid),
  reissue_engine.popular_products(bigint,integer,bigint,integer) FROM PUBLIC;
