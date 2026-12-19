-- Allow additional sales on the ticket when all sales on the prospect are listed.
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
 ((cardinality(team)>0 AND sla_sales_private.closing_sales(t.sales) @> team)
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
