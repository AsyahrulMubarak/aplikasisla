begin;

-- Report branch operations without granting access to the source rows.
create function sla_account_private.workspace_technician_performance(p_cabang text)
returns jsonb language plpgsql stable security definer
set search_path = '' set timezone = 'Asia/Makassar' as $$
declare
  branch text := lower(btrim(p_cabang));
  report jsonb;
begin
  if not sla_account_private.allowed() then
    raise sqlstate 'PT401' using message = 'Akun atau sesi sudah tidak aktif.';
  end if;
  if coalesce(sla_account_private.workspace_role(), '') not in ('teknisi', 'freelance')
    or not coalesce(branch = any(sla_account_private.workspace_branches()), false) then
    raise sqlstate 'PT403' using message = 'Rekap teknisi berada di luar hak akses.';
  end if;

  with roster as (
    select distinct on (n.name_key) n.name_key,
      case when n.name_key = 'muhammad syawal' then 'Muhammad Syawal' else btrim(u.nama_asli) end as nama
    from public.users u
    cross join lateral unnest(public.sla_nama_penggantian_teknisi(u.nama_asli)) n(name_key)
    where (lower(btrim(u.role)) in ('teknisi', 'freelance')
        or (lower(btrim(u.role)) = 'sales' and sla_account_private.work_role_enrolled(u.auth_id)))
      and lower(coalesce(nullif(btrim(u.hak_akses_cabang), ''), nullif(btrim(u.cabang), ''), 'Kendari')) in (branch, 'semua')
    order by n.name_key, (u.auth_id = (select auth.uid())) desc nulls last, u.username
  ), tickets as materialized (
    select t.id_tiket, t.teknisi, lower(btrim(coalesce(t.status, 'Menunggu'))) as status,
      t.waktu_selesai, t.waktu_lapor, t.keterangan, t.konteks_pekerjaan,
      t.teknisi_sebelumnya, t.riwayat_penggantian_teknisi, t.penalti_teknisi_lama,
      coalesce(t.waktu_selesai, t.waktu_lapor) as period_at,
      public.sla_nama_penggantian_teknisi(t.teknisi) as members,
      case when t.waktu_respon is not null and t.tenggat_respon is not null
          then case when t.waktu_respon > t.tenggat_respon then 'GAGAL' else 'TERPENUHI' end
        when t.tenggat_respon is not null then case when now() > t.tenggat_respon then 'GAGAL' else 'AMAN' end
        else t.status_sla_respon end as response,
      case when t.tenggat_waktu is not null and lower(btrim(t.status)) in ('selesai', 'closed', 'on progress', 'menunggu')
          then case when coalesce(t.waktu_selesai, now()) > t.tenggat_waktu then 'TERLAMBAT'
               when lower(btrim(t.status)) in ('selesai', 'closed') then 'TERPENUHI' else 'AMAN' end
        else t.status_sla end as work
    from public.tiket t
    where lower(coalesce(nullif(btrim(t.cabang), ''), 'Kendari')) = branch
      and nullif(btrim(t.id_tiket), '') is not null and btrim(t.id_tiket) not like 'SLS-%'
  ), completed as (
    select coalesce(to_char(waktu_selesai, 'YYYY-MM'), 'all') as period, count(*) as total
    from tickets
    where status in ('selesai', 'closed') and waktu_selesai is not null
    group by grouping sets ((to_char(waktu_selesai, 'YYYY-MM')), ())
  ), performance_events as (
    select r.name_key, to_char(t.period_at, 'YYYY-MM') as period, t.response,
      case when t.status in ('pending', 'outsource') then 'AMAN'
        when t.status = 'on progress' and t.work is distinct from 'TERLAMBAT' then 'AMAN'
        when t.status in ('on progress', 'menunggu') and t.work = 'TERLAMBAT' then 'TERLAMBAT'
        when t.status in ('selesai', 'closed') and t.work in ('TERPENUHI', 'TERLAMBAT') then t.work end as work,
      t.status in ('selesai', 'closed') and t.waktu_selesai is not null as completed,
      cardinality(t.members) = 1 as solo,
      coalesce(t.keterangan ilike '%pending%', false)
        or coalesce(t.konteks_pekerjaan->'events' @> '[{"kind":"pending"}]'::jsonb, false) as pending
    from tickets t cross join lateral unnest(t.members) m(name_key) join roster r using (name_key)
    union all
    select r.name_key, to_char(t.period_at, 'YYYY-MM'),
      btrim(split_part(split_part(t.penalti_teknisi_lama, '|', 2), ':', 2)),
      btrim(split_part(split_part(t.penalti_teknisi_lama, '|', 3), ':', 2)), false, false, false
    from tickets t join roster r on r.name_key = any(public.sla_nama_penggantian_teknisi(split_part(t.penalti_teknisi_lama, '|', 1)))
    where t.penalti_teknisi_lama like '%| Kerja:%'
  ), performance as (
    select name_key, coalesce(period, 'all') as period,
      count(*) filter (where response = 'TERPENUHI') as resp_tepat,
      count(*) filter (where response = 'GAGAL') as resp_telat,
      count(*) filter (where response = 'AMAN') as resp_aman,
      count(*) filter (where work = 'TERPENUHI') as peng_tepat,
      count(*) filter (where work = 'TERLAMBAT') as peng_telat,
      count(*) filter (where work = 'AMAN') as peng_aman,
      count(*) filter (where completed and solo) as solo,
      count(*) filter (where completed and not solo) as tim,
      count(*) filter (where completed and pending) as pending_count
    from performance_events
    group by grouping sets ((name_key, period), (name_key))
    having period is not null or grouping(period) = 1
  ), claim_events as (
    select r.name_key, t.id_tiket,
      to_char(case when j.event is not null then case
            when pg_input_is_valid(j.event->>'waktu_klaim', 'timestamp with time zone')
            then (j.event->>'waktu_klaim')::timestamptz end
          else coalesce(claim.waktu_lapor, g.tanggal_habis, t.period_at) end, 'YYYY-MM') as period
    from tickets t cross join lateral unnest(t.members) m(name_key) join roster r using (name_key)
    join public.garansi g on btrim(g.referensi_tiket_nota) = t.id_tiket
      and lower(coalesce(nullif(btrim(g.cabang), ''), 'Kendari')) = branch
    left join tickets claim on claim.id_tiket = btrim(g.tiket_klaim_garansi)
    left join lateral jsonb_array_elements(case when jsonb_typeof(g.riwayat_klaim_item) = 'array'
      then g.riwayat_klaim_item else '[]'::jsonb end) j(event) on true
    where j.event is not null or g.status ilike '%klaim%'
  ), claims as (
    select name_key, coalesce(period, 'all') as period, count(distinct id_tiket) as garansi_bocor
    from claim_events
    group by grouping sets ((name_key, period), (name_key))
    having period is not null or grouping(period) = 1
  ), replacement_events as (
    select r.name_key, t.id_tiket, to_char(case when pg_input_is_valid(j.event->>'waktu', 'timestamp with time zone')
        then (j.event->>'waktu')::timestamptz end, 'YYYY-MM') as period
    from tickets t
    cross join lateral jsonb_array_elements(coalesce(t.riwayat_penggantian_teknisi,
      public.sla_catatan_penggantian_teknisi(t.keterangan, t.teknisi_sebelumnya, t.teknisi))) j(event)
    join roster r on r.name_key = any(public.sla_nama_penggantian_teknisi(j.event->>'dari'))
      and not (r.name_key = any(public.sla_nama_penggantian_teknisi(j.event->>'ke')))
  ), replacements as (
    select name_key, coalesce(period, 'all') as period, count(*) as penggantian_count,
      count(distinct id_tiket) as penggantian_tiket,
      count(*) filter (where period is null) as penggantian_tanpa_tanggal
    from replacement_events
    group by grouping sets ((name_key, period), (name_key))
    having period is not null or grouping(period) = 1
  ), periods_by_name as (
    select name_key, period from performance
    union select name_key, period from claims
    union select name_key, period from replacements
  ), by_period as (
    select p.period, jsonb_object_agg(p.name_key,
      coalesce(to_jsonb(s) - 'name_key' - 'period', '{}'::jsonb)
      || coalesce(to_jsonb(c) - 'name_key' - 'period', '{}'::jsonb)
      || coalesce(to_jsonb(r) - 'name_key' - 'period', '{}'::jsonb)) as stats
    from periods_by_name p
    left join performance s using (name_key, period)
    left join claims c using (name_key, period)
    left join replacements r using (name_key, period)
    group by p.period
  )
  select jsonb_build_object(
    'completed', (select jsonb_object_agg(period, total) from completed),
    'roster', (select coalesce(jsonb_object_agg(name_key, nama), '{}'::jsonb) from roster),
    'performance', (select coalesce(jsonb_object_agg(period, stats), '{}'::jsonb) from by_period)
  ) into report;
  return report;
end $$;

revoke all on function sla_account_private.workspace_technician_performance(text) from public, anon;
grant execute on function sla_account_private.workspace_technician_performance(text) to authenticated;

create function public.sla_workspace_technician_performance(p_cabang text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select sla_account_private.workspace_technician_performance(p_cabang)
$$;

revoke all on function public.sla_workspace_technician_performance(text) from public, anon;
grant execute on function public.sla_workspace_technician_performance(text) to authenticated;

notify pgrst, 'reload schema';
commit;
