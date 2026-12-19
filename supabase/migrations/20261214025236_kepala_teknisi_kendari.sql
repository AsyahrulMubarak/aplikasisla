create table sla_account_private.kepala_teknisi (
  cabang text primary key check (cabang = 'Kendari'),
  auth_id uuid not null references auth.users(id) on delete cascade
);
create table sla_account_private.kepala_penugasan_awal (
  request_id uuid primary key,
  id_tiket text not null,
  actor_auth_id uuid not null,
  teknisi text not null,
  dibuat_pada timestamptz not null default statement_timestamp()
);
alter table sla_account_private.kepala_teknisi enable row level security;
alter table sla_account_private.kepala_penugasan_awal enable row level security;
revoke all on sla_account_private.kepala_teknisi, sla_account_private.kepala_penugasan_awal
  from public, anon, authenticated, service_role;
grant select, insert on sla_account_private.kepala_penugasan_awal to service_role;
create policy kepala_penugasan_server on sla_account_private.kepala_penugasan_awal
  for all to service_role using (true) with check (true);

do $$
declare
  target uuid;
begin
  select u.auth_id into strict target
  from public.users u
  where lower(btrim(u.nama_asli)) = 'muaz'
    and lower(btrim(u.role)) = 'teknisi'
    and lower(btrim(coalesce(nullif(u.hak_akses_cabang, ''), u.cabang))) = 'kendari'
    and u.account_active and not u.account_sync_pending and u.auth_id is not null;
  insert into sla_account_private.kepala_teknisi (cabang, auth_id)
  values ('Kendari', target);
end;
$$;

create function sla_account_private.is_kepala_teknisi(p_actor uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from sla_account_private.kepala_teknisi k
    join public.users u on u.auth_id = k.auth_id
    where k.auth_id = p_actor and k.cabang = 'Kendari'
      and lower(btrim(u.role)) = 'teknisi'
      and lower(btrim(coalesce(nullif(u.hak_akses_cabang, ''), u.cabang))) = 'kendari'
      and u.account_active and not u.account_sync_pending
  );
$$;
create function sla_account_private.is_kepala_teknisi()
returns boolean language sql stable security definer set search_path = '' as $$
  select (select sla_account_private.allowed())
    and (select sla_account_private.is_kepala_teknisi(auth.uid()));
$$;
revoke all on function sla_account_private.is_kepala_teknisi(uuid),
  sla_account_private.is_kepala_teknisi() from public, anon, authenticated, service_role;
grant execute on function sla_account_private.is_kepala_teknisi(uuid) to service_role;
grant execute on function sla_account_private.is_kepala_teknisi() to authenticated;

alter policy sla_work_role_ticket_read on public.tiket using (
  (select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager', 'direktur', 'sales', 'logistik')
  or ((select sla_account_private.workspace_role()) in ('teknisi', 'freelance')
      and sla_account_private.work_role_member(teknisi))
  or ((select sla_account_private.is_kepala_teknisi())
      and lower(coalesce(nullif(btrim(cabang), ''), 'Kendari')) = 'kendari')
);

create function public.sla_kepala_teknisi_context()
returns boolean language sql stable security invoker set search_path = '' as $$
  select sla_account_private.is_kepala_teknisi();
$$;
revoke all on function public.sla_kepala_teknisi_context() from public, anon, authenticated, service_role;
grant execute on function public.sla_kepala_teknisi_context() to authenticated;

create function sla_account_private.kepala_teknisi_tersedia(p_auth_id uuid, p_at timestamptz)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select not exists (
      select 1 from public.pengajuan_cuti p
      where p.status = 'Disetujui' and p.jenis in ('Izin', 'Sakit')
        and lower(coalesce(nullif(btrim(p.cabang), ''), 'Kendari')) = 'kendari'
        and (p.pengaju_auth_id = u.auth_id
             or (p.pengaju_auth_id is null
                 and lower(btrim(p.nama_pegawai)) = lower(btrim(u.nama_asli))))
        and p.tanggal_mulai <= (p_at at time zone 'Asia/Makassar')::date
        and (p.waktu_pengajuan is null or p.waktu_pengajuan <= p_at)
        and (p.jenis = 'Sakit'
             or coalesce(p.tanggal_selesai_disetujui, p.tanggal_selesai) >= (p_at at time zone 'Asia/Makassar')::date)
        and (p.kembali_bekerja_pada is null or p.kembali_bekerja_pada > p_at)
        and not exists (
          select 1 from public.absensi a
          where lower(btrim(a.nama_pegawai)) = lower(btrim(u.nama_asli))
            and lower(coalesce(nullif(btrim(a.cabang), ''), 'Kendari')) = 'kendari'
            and a.tipe_absen in ('Masuk', 'Masuk Setelah Istirahat')
            and coalesce(a.status_disiplin, '') !~* 'Lupa Absen Masuk|Koreksi|Auto'
            and a.waktu_absen >= p.tanggal_mulai::timestamp at time zone 'Asia/Makassar'
            and (p.jenis <> 'Sakit' or p.waktu_pengajuan is null or a.waktu_absen > p.waktu_pengajuan)
            and a.waktu_absen <= p_at
        )
    )
    from public.users u
    where u.auth_id = p_auth_id and sla_account_private.is_kepala_teknisi(u.auth_id)
  ), false);
$$;

create function sla_account_private.kepala_teknisi_penerima()
returns table (auth_id uuid, phone text)
language sql stable security definer set search_path = '' as $$
  select k.auth_id, public.sla_ops_phone(u.no_wa)
  from sla_account_private.kepala_teknisi k
  join public.users u on u.auth_id = k.auth_id
  where k.cabang = 'Kendari' and sla_account_private.is_kepala_teknisi(k.auth_id)
    and public.sla_ops_phone(u.no_wa) is not null;
$$;
revoke all on function sla_account_private.kepala_teknisi_tersedia(uuid,timestamptz),
  sla_account_private.kepala_teknisi_penerima() from public, anon, authenticated, service_role;
grant execute on function sla_account_private.kepala_teknisi_tersedia(uuid,timestamptz),
  sla_account_private.kepala_teknisi_penerima() to service_role;

-- Keep the existing Admin/Manager workflow and queue contracts intact.
do $$
declare
  definition text;
  anchor text := 'if coalesce(p_guard->>''table'','''')='''' then return true; end if;';
begin
  select pg_get_functiondef('public.sla_ops_guard_valid(jsonb,text)'::regprocedure) into definition;
  if strpos(definition, anchor) = 0 then raise exception 'Definisi penjaga antrean berubah.'; end if;
  execute replace(definition, anchor, $guard$
    if p_guard ? 'kepalaTeknisi' and not exists (
      select 1 from sla_account_private.kepala_teknisi_penerima() k
      where k.auth_id::text = p_guard->>'kepalaTeknisi'
        and k.phone = p_guard->>'kepalaPhone'
        and sla_account_private.kepala_teknisi_tersedia(k.auth_id, statement_timestamp())
        and (not (p_guard ? 'kepalaTanggal') or
             p_guard->>'kepalaTanggal' = (statement_timestamp() at time zone 'Asia/Makassar')::date::text)
    ) then return false; end if;
    if coalesce(p_guard->>'table','')='' then return true; end if;
  $guard$);

  anchor := 'if not public.sla_ops_guard_valid(p_guard,p_branch) then return ''[]''::jsonb; end if;';
  select pg_get_functiondef('public.sla_ops_enqueue(text,text,jsonb,text,text,jsonb,text)'::regprocedure) into definition;
  if strpos(definition, anchor) = 0 then raise exception 'Definisi antrean berubah.'; end if;
  execute replace(definition, anchor, $enqueue$
    if p_branch = 'Kendari' and p_kind = 'ticket_reminder'
        and (p_marker = 'ADMIN_SLA_FAILED' or p_guard ? 'appointmentReminder') then
      select jsonb_build_object('phone', k.phone, 'message',
        replace(p_messages->0->>'message', 'SLA ADMIN GAGAL (BUTUH TEKNISI)', 'SLA DISTRIBUSI KEPALA TEKNISI TERLAMBAT'))
        || jsonb_build_object('head', k.auth_id) into item
      from sla_account_private.kepala_teknisi_penerima() k;
      if not found or p_messages->0->>'message' is null then return '[]'::jsonb; end if;
      p_guard := p_guard || jsonb_build_object('kepalaTeknisi', item->>'head', 'kepalaPhone', item->>'phone');
      p_messages := jsonb_build_array(item - 'head');
    elsif p_branch = 'Kendari' and p_kind = 'ticket_reminder' and p_marker = 'MANAJEMEN_MENUNGGU_3H'
        and not exists (select 1 from public.sla_ops_outbox where event_key = p_key) then
      select coalesce(jsonb_agg(jsonb_set(m, '{message}', to_jsonb(replace(m->>'message',
        'arahkan Admin untuk menetapkan teknisi', 'arahkan Kepala Teknisi untuk menetapkan teknisi')))), '[]')
      into p_messages from jsonb_array_elements(p_messages) m;
    end if;
    if not public.sla_ops_guard_valid(p_guard,p_branch) then return '[]'::jsonb; end if;
  $enqueue$);
end;
$$;

create function sla_account_private.pesan_ringkasan_kepala_teknisi(p_tanggal date)
returns text language sql stable security invoker set search_path = '' as $$
  with status_tiket as (
    select t.id_tiket, t.waktu_lapor, t.klien_lokasi, t.jenis_pekerjaan,
      case lower(btrim(t.status))
        when 'menunggu' then case when cardinality(public.sla_penilaian_nama(t.teknisi)) = 0 then 1 else 2 end
        when 'on progress' then 3
        when 'pending' then 4
      end as urutan
    from public.tiket t
    where t.id_tiket like 'TKT-%'
      and lower(coalesce(nullif(btrim(t.cabang), ''), 'Kendari')) = 'kendari'
  ), kategori(urutan, label) as (
    values (1, 'Menunggu Teknisi'), (2, 'Sudah Ada Teknisi · Masih Menunggu'),
           (3, 'On Progress'), (4, 'Pending')
  ), bagian as (
    select k.urutan, '*' || k.label || ' (' || count(t.id_tiket) || ')*'
      || coalesce(E'\n' || string_agg(
        t.id_tiket || ' — ' ||
        coalesce(nullif(regexp_replace(btrim(t.klien_lokasi), '[[:space:]]+', ' ', 'g'), ''), 'Nama pelanggan belum diisi') ||
        ' — ' ||
        coalesce(nullif(regexp_replace(btrim(t.jenis_pekerjaan), '[[:space:]]+', ' ', 'g'), ''), 'Pekerjaan belum diisi'),
        E'\n' order by t.waktu_lapor nulls last, t.id_tiket), '') as teks
    from kategori k left join status_tiket t using (urutan)
    group by k.urutan, k.label
  )
  select '*Rangkuman Tiket SLA Kendari*' || E'\n' || to_char(p_tanggal, 'DD-MM-YYYY')
    || ' · 08.00 WITA' || E'\n\n' || string_agg(teks, E'\n\n' order by urutan)
  from bagian;
$$;

create function sla_account_private.antrekan_ringkasan_kepala_teknisi(p_at timestamptz default statement_timestamp())
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  hari date := (p_at at time zone 'Asia/Makassar')::date;
  jam_kirim timestamptz := (hari + time '08:00') at time zone 'Asia/Makassar';
  prefix text := 'kepala-teknisi:Kendari:ringkasan:' || hari::text || ':';
  tujuan record;
  isi text;
  potongan text;
  pesan text := '';
  bagian text[] := '{}';
  nomor integer;
  hasil jsonb;
  antre integer := 0;
begin
  select * into tujuan from sla_account_private.kepala_teknisi_penerima();
  if not found or p_at < jam_kirim or p_at >= jam_kirim + interval '5 minutes'
      or not sla_account_private.kepala_teknisi_tersedia(tujuan.auth_id, jam_kirim)
      or not sla_account_private.kepala_teknisi_tersedia(tujuan.auth_id, p_at) then return 0; end if;
  perform pg_advisory_xact_lock(hashtextextended(prefix, 0));
  if exists (select 1 from public.sla_ops_outbox where event_key like prefix || '%') then return 0; end if;
  isi := sla_account_private.pesan_ringkasan_kepala_teknisi(hari);
  foreach potongan in array regexp_split_to_array(isi, E'\n') loop
    if length(pesan) + length(potongan) + 1 > 5500 and pesan <> '' then
      bagian := array_append(bagian, pesan);
      pesan := '';
    end if;
    while length(potongan) > 5500 loop
      bagian := array_append(bagian, left(potongan, 5500));
      potongan := substr(potongan, 5501);
    end loop;
    pesan := case when pesan = '' then potongan else pesan || E'\n' || potongan end;
  end loop;
  if pesan <> '' then bagian := array_append(bagian, pesan); end if;
  for nomor in 1..cardinality(bagian) loop
    hasil := public.sla_ops_enqueue(prefix || lpad(nomor::text, 5, '0'), 'Kendari',
      jsonb_build_array(jsonb_build_object('phone', tujuan.phone, 'message',
        case when cardinality(bagian) > 1 then
          'Rangkuman SLA Kendari · ' || nomor || '/' || cardinality(bagian) || E'\n\n' else '' end || bagian[nomor])),
      'kepala_teknisi_ringkasan', null,
      jsonb_build_object('kepalaTeknisi', tujuan.auth_id, 'kepalaPhone', tujuan.phone, 'kepalaTanggal', hari));
    antre := antre + jsonb_array_length(hasil);
  end loop;
  return antre;
end;
$$;
revoke all on function sla_account_private.pesan_ringkasan_kepala_teknisi(date),
  sla_account_private.antrekan_ringkasan_kepala_teknisi(timestamptz) from public, anon, authenticated, service_role;

create function sla_account_private.kepala_notif_penugasan(
  p_ticket public.tiket, p_old text, p_request uuid, p_actor text
) returns void language plpgsql security invoker set search_path = '' as $$
declare
  pesan jsonb;
begin
  select jsonb_agg(
      jsonb_build_object('phone', recipients.phone, 'message',
        'Bismillah, antum mendapat penugasan untuk tiket *' || p_ticket.id_tiket || '*.' || E'\n\n'
        || 'Klien dan lokasi: ' || left(coalesce(p_ticket.klien_lokasi, '-'), 1000) || E'\n'
        || 'Pekerjaan: ' || left(coalesce(p_ticket.jenis_pekerjaan, '-'), 3800) || E'\n'
        || 'https://aplikasisla.vercel.app/'))
  into pesan
  from (
    select distinct public.sla_ops_phone(u.no_wa) as phone
    from public.users u
    where u.account_active and not u.account_sync_pending and public.sla_ops_phone(u.no_wa) is not null
      and public.sla_gaji_cabang(u) = 'Kendari'
      and lower(regexp_replace(btrim(u.nama_asli), '\s+', ' ', 'g')) = any(public.sla_penilaian_nama(p_ticket.teknisi))
      and not (lower(regexp_replace(btrim(u.nama_asli), '\s+', ' ', 'g')) = any(public.sla_penilaian_nama(p_old)))
  ) recipients;
  if pesan is not null then
    perform public.sla_ops_enqueue('kepala-teknisi:penugasan:' || p_request::text, 'Kendari', pesan,
      'kepala_teknisi_penugasan', p_actor);
  end if;
end;
$$;
revoke all on function sla_account_private.kepala_notif_penugasan(public.tiket,text,uuid,text)
  from public, anon, authenticated, service_role;
grant execute on function sla_account_private.kepala_notif_penugasan(public.tiket,text,uuid,text) to service_role;

-- Extend the existing ticket workflow in place so the verified Edge session,
-- version check, replacement reasons, and performance history still apply.
do $$
declare
  definition text;
  anchor text;
begin
  select pg_get_functiondef('public.sla_tiket_workflow(uuid,text,text,integer,uuid,jsonb,jsonb)'::regprocedure) into definition;
  anchor := 'names text[]:=''{}'';';
  if strpos(definition, anchor) = 0 then raise exception 'Deklarasi alur tiket berubah.'; end if;
  definition := replace(definition, anchor, anchor
    || ' kepala boolean; penugasan sla_account_private.kepala_penugasan_awal%rowtype;');

  anchor := 'if not managing and not (actor_role in (''teknisi'',''freelance'') and own_ticket and p_action=''pending'')';
  if strpos(definition, anchor) = 0 then raise exception 'Pemeriksaan akses alur tiket berubah.'; end if;
  definition := replace(definition, anchor, $access$
    kepala := actor_role = 'teknisi' and p_action = 'replacement'
      and lower(coalesce(nullif(btrim(t.cabang), ''), 'Kendari')) = 'kendari'
      and sla_account_private.is_kepala_teknisi(p_auth_id);
    if not managing and not coalesce(kepala, false)
      and not (actor_role in ('teknisi','freelance') and own_ticket and p_action='pending')
  $access$);

  anchor := 'fingerprint:=md5(jsonb_build_object(''patch'',p_patch,''context'',p_context)::text);';
  if strpos(definition, anchor) = 0 then raise exception 'Awal audit alur tiket berubah.'; end if;
  definition := replace(definition, anchor, $head$
    if kepala then
      if p_patch - 'teknisi' <> '{}'::jsonb or jsonb_typeof(p_patch->'teknisi') is distinct from 'string' then
        raise exception 'Kepala Teknisi hanya dapat mengubah alokasi teknisi.';
      end if;
      select * into penugasan from sla_account_private.kepala_penugasan_awal where request_id = p_request_id;
      if found then
        if penugasan.id_tiket <> p_id_tiket or penugasan.actor_auth_id <> p_auth_id
          or public.sla_penilaian_nama(penugasan.teknisi) <> public.sla_penilaian_nama(p_patch->>'teknisi') then
          raise exception 'ID permintaan sudah dipakai untuk alokasi lain.';
        end if;
        return jsonb_build_object('status','sukses','replayed',true,'data',jsonb_build_array(to_jsonb(t)));
      end if;
    end if;
    fingerprint:=md5(jsonb_build_object('patch',p_patch,'context',p_context)::text);
  $head$);

  anchor := 'if p_action=''pending'' then' || chr(10) || '  allowed:=';
  if strpos(definition, anchor) = 0 then raise exception 'Daftar kolom alur tiket berubah.'; end if;
  definition := replace(definition, anchor, $initial$
    if kepala then
      normalized := public.sla_penilaian_nama(p_patch->>'teknisi');
      if cardinality(normalized) not between 1 and 32 then raise exception 'Pilih 1–32 teknisi Kendari.'; end if;
      foreach member in array normalized loop
        select count(*), max(x.nama_asli) into cnt, canonical
        from public.users x
        where lower(regexp_replace(btrim(x.nama_asli), '\s+', ' ', 'g')) = member
          and x.account_active and not x.account_sync_pending
          and public.sla_gaji_cabang(x) = 'Kendari'
          and (lower(btrim(x.role)) in ('teknisi','freelance') or
            (lower(btrim(x.role)) = 'sales' and sla_account_private.work_role_enrolled(x.auth_id)));
        if cnt <> 1 then raise exception 'Pilih teknisi Kendari dengan profil aktif dan unik.'; end if;
        names := array_append(names, canonical);
      end loop;
      if cardinality(public.sla_penilaian_nama(t.teknisi)) = 0 then
        insert into sla_account_private.kepala_penugasan_awal (request_id,id_tiket,actor_auth_id,teknisi)
        values (p_request_id,p_id_tiket,p_auth_id,array_to_string(names, ', '));
        update public.tiket set teknisi = array_to_string(names, ', ')
        where id_tiket = p_id_tiket returning * into t;
        perform sla_account_private.kepala_notif_penugasan(t, null, p_request_id, u.username);
        return jsonb_build_object('status','sukses','replayed',false,'data',jsonb_build_array(to_jsonb(t)));
      end if;
      names := '{}';
    end if;
    if p_action='pending' then
      allowed:=
  $initial$);
  anchor := 'if not managing or category not in';
  if strpos(definition, anchor) = 0 then raise exception 'Pemeriksaan pergantian teknisi berubah.'; end if;
  definition := replace(definition, anchor, 'if (not managing and not coalesce(kepala, false)) or category not in');
  anchor := 'Pergantian memerlukan admin, alasan, serta hasil dan sisa pekerjaan minimal 10 karakter.';
  definition := replace(definition, anchor, 'Lengkapi alasan pergantian serta hasil dan sisa pekerjaan minimal 10 karakter.');

  anchor := 'values(t.id_tiket,coalesce(t.cabang,''Kendari''),p_request_id,u.username,p_auth_id,p_action,event);';
  if strpos(definition, anchor) = 0 then raise exception 'Audit pergantian teknisi berubah.'; end if;
  definition := replace(definition, anchor, anchor || $notify$
    if kepala then
      perform sla_account_private.kepala_notif_penugasan(t, event->>'from', p_request_id, u.username);
    end if;
  $notify$);
  execute definition;
end;
$$;

-- Cron runs in GMT. Midnight GMT is 08.00 in Asia/Makassar every day.
select cron.schedule('sla-ringkasan-kepala-teknisi-kendari', '0 0 * * *',
  'select sla_account_private.antrekan_ringkasan_kepala_teknisi()');
