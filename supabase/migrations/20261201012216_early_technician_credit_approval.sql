-- The correction window still controls attendance and salary evaluation.
-- Only technician/freelance approvals open at the start of the next month.
set local lock_timeout='5s';

do $migration$
declare
  definition text;
  context_marker constant text := $marker$'closed',$marker$;
  approval_marker constant text := $marker$if not (context->>'closed')::boolean or p_periode<'2026-11' then raise exception 'Pengesahan dimulai November dan setelah masa koreksi tanggal 7 berakhir.'; end if;$marker$;
begin
  definition := pg_get_functiondef('public.sla_performa_akses(uuid,text,text)'::regprocedure);
  if length(definition)-length(replace(definition,context_marker,'')) <> length(context_marker)
    or position($marker$'approvalOpen'$marker$ in definition)>0 then
    raise exception 'Definisi akses performa berubah. Periksa migrasi pengesahan teknisi.';
  end if;
  execute replace(definition,context_marker,$body$'approvalOpen', p_periode>='2026-11' and
    public.sla_gaji_sekarang() >= (
      (p_periode||'-01')::date + interval '1 month' +
      case when lower(target.role) in ('teknisi','freelance') then interval '0 days' else interval '7 days' end
    ) at time zone 'Asia/Makassar',
  'closed',$body$);

  definition := pg_get_functiondef('public.sla_performa_sahkan(uuid,text,text,integer,text,jsonb,jsonb)'::regprocedure);
  if length(definition)-length(replace(definition,approval_marker,'')) <> length(approval_marker) then
    raise exception 'Definisi pengesahan performa berubah. Periksa migrasi pengesahan teknisi.';
  end if;
  execute replace(definition,approval_marker,$body$if p_periode<'2026-11' then
  raise exception 'Pengesahan resmi dimulai November 2026.';
 end if;
 if not coalesce((context->>'approvalOpen')::boolean,false) then
  if context->'source'->'data'->'profile'->>'role'='sales' then
   raise exception 'Pengesahan sales tersedia mulai tanggal 8 bulan berikutnya.';
  end if;
  raise exception 'Pengesahan teknisi tersedia setelah bulan penilaian berakhir.';
 end if;$body$);
end
$migration$;

notify pgrst,'reload schema';
