CREATE SCHEMA reissue_engine;
REVOKE ALL ON SCHEMA reissue_engine FROM PUBLIC;

-- Keep one product identity and the existing foreign keys. Legacy pages use
-- the automatically updatable community catalogue view.
ALTER TABLE public.products RENAME TO product_records;
ALTER TABLE public.product_records ADD COLUMN engine_managed boolean NOT NULL DEFAULT false;
ALTER TABLE public.product_records ADD UNIQUE (brand_id,id);
CREATE VIEW public.products AS
SELECT id,slug,name,brand_id,category_id,subcategory,model,reference_number,sku,description,history,
       release_year,discontinued_year,retail_price,currency,colours,materials,country,availability,
       verification,demo,deleted_at,created_at,lifecycle_status,discontinuation_date,
       verification_level,verified_at,variants,merged_into_id
FROM public.product_records WHERE NOT engine_managed
WITH LOCAL CHECK OPTION;

-- Existing views retain references by OID after a rename. Keep Engine rows out
-- of the community search index, including during full rebuilds.
CREATE OR REPLACE VIEW public.archive_search_input(product_id,title,identifiers,brand,aliases,document) AS
SELECT p.id,archive_fold(p.name),
 ARRAY(SELECT archive_fold(i) FROM unnest(ARRAY[p.model,p.reference_number,p.sku]) i WHERE i IS NOT NULL),
 archive_fold(b.name),archive_fold(concat_ws(' ',array_to_string(b.aliases,' '),a.names)),
 archive_fold(concat_ws(' ',p.name,p.model,p.reference_number,p.sku,b.name,array_to_string(b.aliases,' '),c.name,p.subcategory,
 p.description,p.history,p.release_year,p.discontinued_year,array_to_string(p.colours,' '),array_to_string(p.materials,' '),
 p.country,a.names,x.specs,array_to_string(p.variants,' '),nullif(p.lifecycle_status,'unknown')))
FROM public.products p JOIN public.brands b ON b.id=p.brand_id JOIN public.categories c ON c.id=p.category_id
LEFT JOIN LATERAL (SELECT string_agg(alias,' ') names FROM public.product_aliases WHERE product_id=p.id) a ON true
LEFT JOIN LATERAL (SELECT string_agg(name || ' ' || value,' ') specs FROM public.product_attributes WHERE product_id=p.id) x ON true;
REVOKE ALL ON public.product_records,public.products FROM PUBLIC;
DO $$
DECLARE exposed_role text;
BEGIN
  FOR exposed_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON public.product_records,public.products FROM %I',exposed_role);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.sync_product_search() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='product_records' THEN
    IF NOT NEW.engine_managed THEN PERFORM public.rebuild_product_search(NEW.id); END IF;
  ELSIF TG_OP='DELETE' THEN PERFORM public.rebuild_product_search(OLD.product_id);
  ELSE PERFORM public.rebuild_product_search(NEW.product_id);
  END IF;
  RETURN NULL;
END $$;

CREATE TABLE reissue_engine.workspaces (
  brand_id bigint PRIMARY KEY REFERENCES public.brands ON DELETE RESTRICT,
  archive_enabled boolean NOT NULL DEFAULT false,
  archive_intro text NOT NULL DEFAULT '' CHECK (length(archive_intro)<=1200),
  accent_hex text CHECK (accent_hex ~ '^#[0-9A-Fa-f]{6}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE reissue_engine.members (
  brand_id bigint REFERENCES reissue_engine.workspaces ON DELETE CASCADE,
  user_id uuid REFERENCES public.profiles ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner','editor','analyst')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_id,user_id)
);
CREATE INDEX engine_members_user ON reissue_engine.members(user_id,brand_id);

CREATE FUNCTION reissue_engine.verified_actor() RETURNS uuid
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT id FROM public.profiles
  WHERE id=(SELECT public.reissue_actor()) AND disabled_at IS NULL AND email_verified_at IS NOT NULL
$$;
CREATE FUNCTION reissue_engine.is_admin() RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id=(SELECT reissue_engine.verified_actor()) AND role='admin')
$$;
CREATE FUNCTION reissue_engine.member_role(target bigint) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT role FROM reissue_engine.members WHERE brand_id=target AND user_id=(SELECT reissue_engine.verified_actor())
$$;
CREATE FUNCTION reissue_engine.can_read(target bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT (SELECT reissue_engine.is_admin()) OR reissue_engine.member_role(target) IS NOT NULL
$$;
CREATE FUNCTION reissue_engine.can_edit(target bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT coalesce(reissue_engine.member_role(target) IN ('owner','editor'),false)
$$;

ALTER TABLE reissue_engine.workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE reissue_engine.members ENABLE ROW LEVEL SECURITY;
CREATE POLICY workspace_read ON reissue_engine.workspaces FOR SELECT USING (reissue_engine.can_read(brand_id));
CREATE POLICY workspace_create ON reissue_engine.workspaces FOR INSERT WITH CHECK ((SELECT reissue_engine.is_admin()));
CREATE POLICY workspace_settings ON reissue_engine.workspaces FOR UPDATE
  USING (reissue_engine.member_role(brand_id)='owner') WITH CHECK (reissue_engine.member_role(brand_id)='owner');
CREATE POLICY member_read ON reissue_engine.members FOR SELECT USING (reissue_engine.can_read(brand_id));
CREATE POLICY member_seed ON reissue_engine.members FOR INSERT WITH CHECK ((SELECT reissue_engine.is_admin()) AND role='owner');
CREATE POLICY member_remove ON reissue_engine.members FOR DELETE
  USING (reissue_engine.member_role(brand_id)='owner' AND role<>'owner');

CREATE TABLE reissue_engine.invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id bigint NOT NULL REFERENCES reissue_engine.workspaces ON DELETE CASCADE,
  recipient_hash text NOT NULL CHECK (recipient_hash ~ '^[a-f0-9]{64}$'),
  role text NOT NULL CHECK (role IN ('editor','analyst')),
  token_hash text NOT NULL UNIQUE,
  issued_by uuid REFERENCES public.profiles ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '7 days'
);
CREATE INDEX engine_invites_brand ON reissue_engine.invitations(brand_id,id);
CREATE UNIQUE INDEX engine_invites_pending ON reissue_engine.invitations(brand_id,recipient_hash) WHERE status='pending';
ALTER TABLE reissue_engine.invitations ENABLE ROW LEVEL SECURITY;
CREATE POLICY invite_read ON reissue_engine.invitations FOR SELECT USING (reissue_engine.member_role(brand_id)='owner');
CREATE POLICY invite_write ON reissue_engine.invitations FOR INSERT
  WITH CHECK (reissue_engine.member_role(brand_id)='owner' AND issued_by=(SELECT reissue_engine.verified_actor()));
CREATE POLICY invite_revoke ON reissue_engine.invitations FOR UPDATE
  USING (reissue_engine.member_role(brand_id)='owner' AND status='pending')
  WITH CHECK (reissue_engine.member_role(brand_id)='owner' AND status='revoked');
CREATE FUNCTION reissue_engine.provisioning_owner(recipient_email text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE recipient uuid;
BEGIN
  IF NOT reissue_engine.is_admin() THEN RETURN NULL; END IF;
  SELECT id INTO recipient FROM public.profiles
  WHERE email=recipient_email AND disabled_at IS NULL AND email_verified_at IS NOT NULL;
  RETURN recipient;
END $$;

CREATE FUNCTION reissue_engine.accept_invitation(hash text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid := reissue_engine.verified_actor(); invite reissue_engine.invitations; expected_hash text;
BEGIN
  IF actor IS NULL THEN RETURN NULL; END IF;
  SELECT encode(sha256(convert_to(email,'UTF8')),'hex') INTO expected_hash FROM public.profiles WHERE id=actor;
  UPDATE reissue_engine.invitations i SET status='accepted'
  WHERE i.token_hash=hash AND i.recipient_hash=expected_hash AND i.status='pending' AND i.expires_at>now()
    AND EXISTS (SELECT 1 FROM reissue_engine.members m JOIN public.profiles p ON p.id=m.user_id
      WHERE m.brand_id=i.brand_id AND m.user_id=i.issued_by AND m.role='owner'
        AND p.disabled_at IS NULL AND p.email_verified_at IS NOT NULL)
  RETURNING i.* INTO invite;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO reissue_engine.members(brand_id,user_id,role) VALUES(invite.brand_id,actor,invite.role)
  ON CONFLICT (brand_id,user_id) DO NOTHING;
  RETURN invite.brand_id;
END $$;

CREATE TABLE reissue_engine.product_controls (
  product_id bigint PRIMARY KEY,
  brand_id bigint NOT NULL REFERENCES reissue_engine.workspaces,
  FOREIGN KEY (brand_id,product_id) REFERENCES public.product_records(brand_id,id) ON DELETE CASCADE,
  lifecycle text NOT NULL DEFAULT 'Draft' CHECK (lifecycle IN ('Draft','R1','R2','R3','R4','R5','RX')),
  exclusions text[] NOT NULL DEFAULT '{}' CHECK (exclusions <@ ARRAY['permanent_exclusivity','unavailable_ip','unresolved_safety','manufacturing_impossible']),
  feasibility text NOT NULL DEFAULT 'unknown' CHECK (feasibility IN ('unknown','possible','confirmed','impossible')),
  discontinuation_reason text,
  source_kind text NOT NULL CHECK (source_kind IN ('brand','licensed','historical')),
  source_reference text NOT NULL CHECK (length(source_reference) BETWEEN 1 AND 1200),
  source_rights text NOT NULL CHECK (length(source_rights) BETWEEN 1 AND 1200),
  source_retrieved_on date NOT NULL,
  specs jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(specs)='object'),
  sizes text[] NOT NULL DEFAULT '{}',
  authorized_image_url text CHECK (authorized_image_url ~ '^https://'),
  archive boolean NOT NULL DEFAULT false,
  discover boolean NOT NULL DEFAULT false,
  embedded boolean NOT NULL DEFAULT false,
  publication_evidence text,
  published_at timestamptz,
  decision_reason text,
  CHECK (NOT (archive OR discover OR embedded) OR (
    lifecycle IN ('R1','R2','R3','R4','R5') AND cardinality(exclusions)=0
    AND feasibility<>'impossible' AND length(coalesce(publication_evidence,''))>=8 AND published_at IS NOT NULL
  )),
  CHECK (lifecycle IN ('Draft','RX') OR (cardinality(exclusions)=0 AND feasibility<>'impossible')),
  CHECK (lifecycle NOT IN ('R3','R4','R5') OR feasibility='confirmed')
);
CREATE INDEX engine_products_brand ON reissue_engine.product_controls(brand_id,product_id DESC);
CREATE INDEX engine_products_discover ON reissue_engine.product_controls(product_id DESC) WHERE discover;
CREATE INDEX engine_products_archive ON reissue_engine.product_controls(brand_id,product_id DESC) WHERE archive;
CREATE INDEX engine_product_search ON public.product_records USING gin (
  to_tsvector('simple'::regconfig,name || ' ' || description)
) WHERE engine_managed;
ALTER TABLE reissue_engine.product_controls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_records ENABLE ROW LEVEL SECURITY;
CREATE POLICY engine_control_read ON reissue_engine.product_controls FOR SELECT USING (reissue_engine.can_read(brand_id));
CREATE POLICY engine_control_write ON reissue_engine.product_controls FOR ALL
  USING (reissue_engine.can_edit(brand_id)) WITH CHECK (reissue_engine.can_edit(brand_id));
CREATE POLICY engine_record_read ON public.product_records FOR SELECT USING (engine_managed AND reissue_engine.can_read(brand_id));
CREATE POLICY engine_record_write ON public.product_records FOR ALL
  USING (engine_managed AND reissue_engine.can_edit(brand_id)) WITH CHECK (engine_managed AND NOT demo AND reissue_engine.can_edit(brand_id));

-- Project only authorized public fields. The migration owner owns these views.
CREATE VIEW reissue_engine.public_archives WITH (security_barrier=true) AS
SELECT b.id brand_id,b.name brand_name,b.slug brand_slug,w.archive_intro,w.accent_hex
FROM reissue_engine.workspaces w JOIN public.brands b ON b.id=w.brand_id WHERE w.archive_enabled;
CREATE VIEW reissue_engine.public_products WITH (security_barrier=true) AS
SELECT p.id,p.slug,p.name,p.description,p.brand_id,b.slug brand_slug,b.name brand_name,
       c.slug category,p.release_year,p.colours,p.materials,p.variants,x.sizes,x.authorized_image_url,
       x.lifecycle,x.archive AND w.archive_enabled AS archive,x.discover,x.embedded,
       to_tsvector('simple'::regconfig,p.name || ' ' || p.description) AS search_document
FROM public.product_records p JOIN reissue_engine.product_controls x ON x.product_id=p.id
JOIN public.brands b ON b.id=p.brand_id JOIN public.categories c ON c.id=p.category_id
JOIN reissue_engine.workspaces w ON w.brand_id=p.brand_id
WHERE p.engine_managed AND NOT p.demo AND p.deleted_at IS NULL AND
  (x.discover OR x.embedded OR (x.archive AND w.archive_enabled));

CREATE TABLE reissue_engine.audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  brand_id bigint NOT NULL REFERENCES reissue_engine.workspaces,
  actor_id uuid REFERENCES public.profiles ON DELETE SET NULL,
  action text NOT NULL,
  target text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX engine_audit_brand ON reissue_engine.audit(brand_id,id DESC);
ALTER TABLE reissue_engine.audit ENABLE ROW LEVEL SECURITY;
CREATE POLICY engine_audit_read ON reissue_engine.audit FOR SELECT USING (reissue_engine.can_read(brand_id));
CREATE POLICY engine_audit_write ON reissue_engine.audit FOR INSERT WITH CHECK (
  reissue_engine.can_read(brand_id) AND actor_id=(SELECT reissue_engine.verified_actor())
);

CREATE FUNCTION reissue_engine.guard_product_lifecycle() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.lifecycle<>'Draft' THEN RAISE check_violation USING MESSAGE='Product must start in Draft'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.lifecycle=OLD.lifecycle THEN RETURN NEW; END IF;
  IF length(coalesce(NEW.decision_reason,''))<8 OR NOT (
    (OLD.lifecycle='Draft' AND NEW.lifecycle IN ('R1','RX')) OR
    (OLD.lifecycle='R1' AND NEW.lifecycle IN ('R2','RX')) OR
    (OLD.lifecycle='R2' AND NEW.lifecycle IN ('R1','R3','RX')) OR
    (OLD.lifecycle='R3' AND NEW.lifecycle IN ('R2','R4','RX')) OR
    (OLD.lifecycle='R4' AND NEW.lifecycle IN ('R3','R5','RX')) OR
    (OLD.lifecycle='RX' AND NEW.lifecycle='Draft')
  ) THEN RAISE check_violation USING MESSAGE='Invalid product lifecycle transition'; END IF;
  IF NEW.lifecycle='RX' AND cardinality(NEW.exclusions)=0 AND NEW.feasibility<>'impossible' THEN
    RAISE check_violation USING MESSAGE='An eligibility exclusion is required';
  END IF;
  IF NEW.lifecycle='R1' AND NOT EXISTS (
    SELECT 1 FROM public.product_records WHERE id=NEW.product_id AND lifecycle_status='discontinued'
  ) THEN RAISE check_violation USING MESSAGE='Discontinuation must be confirmed'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER engine_product_lifecycle BEFORE INSERT OR UPDATE ON reissue_engine.product_controls
FOR EACH ROW EXECUTE FUNCTION reissue_engine.guard_product_lifecycle();

REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA reissue_engine FROM PUBLIC;
