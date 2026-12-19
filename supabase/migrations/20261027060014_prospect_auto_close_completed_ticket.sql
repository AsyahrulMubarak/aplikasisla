BEGIN;
-- Match completed tickets in either creation order, using the existing branch,
-- contact and complete sales-team identity. Never use an old completion when a
-- newer matching ticket is still active. All functions retain the caller's RLS.
CREATE OR REPLACE FUNCTION sla_sales_private.closing_phone(v text)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT regexp_replace(regexp_replace(regexp_replace(coalesce(v,''),'[^0-9]','','g'),'^0','62'),'^8','628')
$$;
CREATE OR REPLACE FUNCTION sla_sales_private.closing_branch(v text)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT lower(coalesce(nullif(btrim(v),''),'Kendari'))
$$;
CREATE OR REPLACE FUNCTION sla_sales_private.closing_name(v text)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT lower(regexp_replace(btrim(coalesce(v,'')),'[[:space:]]+',' ','g'))
$$;
CREATE OR REPLACE FUNCTION sla_sales_private.closing_sales(v text)
RETURNS text[] LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT coalesce(array_agg(DISTINCT n ORDER BY n),ARRAY[]::text[]) FROM
 (SELECT sla_sales_private.closing_name(s) n FROM unnest(string_to_array(coalesce(v,''),',')) s) names WHERE n<>''
$$;
CREATE OR REPLACE FUNCTION sla_sales_private.closing_active(v text)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT sla_sales_private.closing_name(v) IN ('tahap penawaran','kunjungan toko','on progress','pending','proses servis')
$$;

CREATE OR REPLACE FUNCTION sla_sales_private.completed_ticket_for_prospect(b text,w text,s text,n text)
RETURNS text LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE candidate record; phone text:=sla_sales_private.closing_phone(w);
 branch text:=sla_sales_private.closing_branch(b); team text[]:=sla_sales_private.closing_sales(s);
 person text:=sla_sales_private.closing_name(n); matches text[];
BEGIN
 IF phone !~ '^628[0-9]{7,12}$' OR branch NOT IN ('kendari','raha') THEN RETURN NULL; END IF;
 SELECT array_agg(t.id_tiket ORDER BY t.id_tiket) INTO matches FROM public.tiket t
 WHERE sla_sales_private.closing_branch(t.cabang)=branch AND sla_sales_private.closing_phone(t.no_wa_klien)=phone
 AND t.waktu_lapor IS NOT NULL AND
 ((cardinality(sla_sales_private.closing_sales(t.sales))>0 AND sla_sales_private.closing_sales(t.sales)=team)
  OR (cardinality(sla_sales_private.closing_sales(t.sales))=0 AND person<>'' AND
   person IN (sla_sales_private.closing_name(t.klien_lokasi),sla_sales_private.closing_name(t.nama_customer))));
 IF coalesce(cardinality(matches),0)=0 THEN RETURN NULL; END IF;
 SELECT t.id_tiket,t.status,t.waktu_lapor INTO candidate FROM public.tiket t
 WHERE t.id_tiket=ANY(matches) ORDER BY t.waktu_lapor DESC,t.id_tiket DESC LIMIT 1;
 IF EXISTS(SELECT 1 FROM public.tiket t WHERE t.id_tiket=ANY(matches) AND t.id_tiket<>candidate.id_tiket
           AND t.waktu_lapor=candidate.waktu_lapor) THEN RETURN NULL; END IF;
 IF sla_sales_private.closing_name(candidate.status) NOT IN ('selesai','closed','closing') THEN RETURN NULL; END IF;
 RETURN candidate.id_tiket;
END $$;

-- These are short database-only writes. Take the same transaction lock before
-- either table's rows are modified, so simultaneous prospect/ticket writes do
-- not both miss an uncommitted counterpart. No network calls occur under it.
CREATE OR REPLACE FUNCTION sla_sales_private.lock_prospect_closing_writes()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 PERFORM pg_catalog.pg_advisory_xact_lock(194582701,82701);
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS sla_000_closing_write_order ON public.prospek;
CREATE TRIGGER sla_000_closing_write_order BEFORE INSERT OR UPDATE OF status_prospek,no_wa,sales_penanggung_jawab,cabang,nama_calon_customer,tanggal_input
ON public.prospek FOR EACH STATEMENT EXECUTE FUNCTION sla_sales_private.lock_prospect_closing_writes();
DROP TRIGGER IF EXISTS sla_000_closing_write_order ON public.tiket;
CREATE TRIGGER sla_000_closing_write_order BEFORE INSERT OR UPDATE OF status,no_wa_klien,sales,cabang,klien_lokasi,nama_customer,waktu_lapor
ON public.tiket FOR EACH STATEMENT EXECUTE FUNCTION sla_sales_private.lock_prospect_closing_writes();

CREATE OR REPLACE FUNCTION sla_sales_private.guard_closing()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor_role text; previous text:=''; target text:=sla_sales_private.closing_name(new.status_prospek);
 source_ticket text; scope_branch text;
BEGIN
 IF auth.uid() IS NOT NULL THEN SELECT lower(btrim(role)) INTO actor_role FROM public.users WHERE auth_id=auth.uid(); END IF;
 IF TG_OP='UPDATE' THEN
  previous:=sla_sales_private.closing_name(old.status_prospek);
  IF actor_role='sales' AND previous~'closing|deal' AND target<>previous THEN
   RAISE EXCEPTION 'Closing mengikuti status tiket dan tidak dapat diubah manual oleh sales.';
  END IF;
 END IF;
 IF sla_sales_private.closing_active(new.status_prospek) OR target~'closing|deal' THEN
  source_ticket:=sla_sales_private.completed_ticket_for_prospect(new.cabang,new.no_wa,new.sales_penanggung_jawab,new.nama_calon_customer);
  IF source_ticket IS NOT NULL THEN
   scope_branch:=CASE sla_sales_private.closing_branch(new.cabang) WHEN 'kendari' THEN 'Kendari' WHEN 'raha' THEN 'Raha' END;
   IF actor_role='sales' AND NOT sla_sales_private.can_scope(scope_branch,new.sales_penanggung_jawab) THEN
    RAISE EXCEPTION 'Prospek berada di luar tanggung jawab atau hak akses Anda.';
   END IF;
   new.status_prospek:='Closing / Deal';
   RETURN new;
  END IF;
 END IF;
 IF actor_role='sales' AND target~'closing|deal' AND target<>previous THEN
  RAISE EXCEPTION 'Closing hanya otomatis setelah tiket terkait berstatus selesai / closing.';
 END IF;
 RETURN new;
END $$;
DROP TRIGGER IF EXISTS sla_sales_closing_from_ticket ON public.prospek;
CREATE TRIGGER sla_sales_closing_from_ticket BEFORE INSERT OR UPDATE OF status_prospek,no_wa,sales_penanggung_jawab,cabang,nama_calon_customer,tanggal_input
ON public.prospek FOR EACH ROW EXECUTE FUNCTION sla_sales_private.guard_closing();

CREATE OR REPLACE FUNCTION sla_sales_private.close_prospects_from_completed_ticket()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF sla_sales_private.closing_name(new.status) NOT IN ('selesai','closed','closing') THEN RETURN NULL; END IF;
 UPDATE public.prospek p SET status_prospek='Closing / Deal'
 WHERE sla_sales_private.closing_active(p.status_prospek)
 AND sla_sales_private.closing_branch(p.cabang)=sla_sales_private.closing_branch(new.cabang)
 AND sla_sales_private.closing_phone(p.no_wa)=sla_sales_private.closing_phone(new.no_wa_klien)
 AND sla_sales_private.completed_ticket_for_prospect(p.cabang,p.no_wa,p.sales_penanggung_jawab,p.nama_calon_customer) IS NOT NULL;
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS sla_sales_auto_close_prospects ON public.tiket;
CREATE TRIGGER sla_sales_auto_close_prospects AFTER INSERT OR UPDATE OF status,no_wa_klien,sales,cabang,klien_lokasi,nama_customer,waktu_lapor
ON public.tiket FOR EACH ROW EXECUTE FUNCTION sla_sales_private.close_prospects_from_completed_ticket();

CREATE INDEX IF NOT EXISTS sla_tiket_prospect_contact ON public.tiket
 (sla_sales_private.closing_branch(cabang),sla_sales_private.closing_phone(no_wa_klien),waktu_lapor DESC);
CREATE INDEX IF NOT EXISTS sla_prospek_active_contact ON public.prospek
 (sla_sales_private.closing_branch(cabang),sla_sales_private.closing_phone(no_wa))
 WHERE sla_sales_private.closing_active(status_prospek);

REVOKE ALL ON FUNCTION sla_sales_private.closing_phone(text),sla_sales_private.closing_branch(text),
 sla_sales_private.closing_name(text),sla_sales_private.closing_sales(text),sla_sales_private.closing_active(text),
 sla_sales_private.completed_ticket_for_prospect(text,text,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION sla_sales_private.closing_phone(text),sla_sales_private.closing_branch(text),
 sla_sales_private.closing_name(text),sla_sales_private.closing_sales(text),sla_sales_private.closing_active(text),
 sla_sales_private.completed_ticket_for_prospect(text,text,text,text) TO authenticated,service_role;
REVOKE ALL ON FUNCTION sla_sales_private.lock_prospect_closing_writes(),sla_sales_private.close_prospects_from_completed_ticket()
 FROM PUBLIC,anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
