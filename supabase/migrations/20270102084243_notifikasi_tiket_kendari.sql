begin;
set local lock_timeout = '3s';

-- Opt in to server delivery by inserting via this updatable PostgREST view.
-- The base table still enforces its permissions, RLS, defaults and triggers.
-- An older Admin tab posts to /tiket and sends its own WhatsApp messages.
create view public.sla_input_tiket_kendari with (security_invoker = true) as
  select t.* from public.tiket t
  where t.cabang = 'Kendari' and t.status = 'Menunggu' and t.id_tiket ~ '^TKT-[0-9]+$'
    and ((select sla_account_private.workspace_role()) = 'admin'
      or (select sla_account_private.is_kepala_teknisi()))
  with local check option;
revoke all on public.sla_input_tiket_kendari from public, anon, authenticated, service_role;
grant select, insert on public.sla_input_tiket_kendari to authenticated;

-- One rendering of the saved ticket for either creator. The customer never
-- receives the internal sales, appointment or SLA fields.
create function sla_account_private.pesan_tiket_kendari(
  t public.tiket, untuk_klien boolean, pengganti boolean default false
) returns text language plpgsql stable security invoker set search_path = '' as $$
declare
  layanan text := t.jenis_layanan;
  tag constant text := '#[ \t]*kelengkapan[ \t]*[:=][ \t]*([^#\r\n]*)';
  pekerjaan text;
  barang text;
  merek text := nullif(nullif(btrim(regexp_replace(t.merk_mesin, '\s+', ' ', 'g')), ''), '-');
  serial text := nullif(nullif(btrim(regexp_replace(t.serial_number, '\s+', ' ', 'g')), ''), '-');
  kontak jsonb;
  nama text;
  nomor text;
  janji timestamp := t.jadwal_klien at time zone 'Asia/Makassar';
  rincian text;
  awal text;
  akhir text;
  ruang integer;
begin
  -- Some older tickets stored accessories inline, before the separate form field.
  select string_agg(btrim(baris, E' \t'), E'\n' order by urut) into pekerjaan
  from regexp_split_to_table(regexp_replace(t.jenis_pekerjaan, tag, '', 'gi'), E'\r?\n')
    with ordinality as x(baris, urut) where btrim(baris, E' \t') <> '';
  barang := nullif(array_to_string(t.kelengkapan, ', '), '');
  if barang is null then
    select string_agg(nullif(btrim(m[1]), ''), ', ' order by urut) into barang
    from regexp_matches(t.jenis_pekerjaan, tag, 'gi') with ordinality as x(m, urut);
  end if;
  if layanan is null or layanan not in ('perbaikan','instalasi') then
    layanan := case when substring(lower(pekerjaan) from
      '\m(instalasi|pemasangan|pasang|install(?:ation)?|perbaikan|servis|service)\M')
      in ('instalasi','pemasangan','pasang','install','installation') then 'instalasi' else 'perbaikan' end;
  end if;
  rincian := concat_ws(E'\n',
    '📍 *Cabang:* Kendari',
    '🖨️ *Merek Mesin:* ' || merek,
    '🔢 *Serial Number:* ' || serial,
    case when untuk_klien and layanan = 'perbaikan' then '🛠️ *Keluhan:* '
      else '🛠️ *Pekerjaan:* ' end || pekerjaan,
    '📦 *Kelengkapan:* ' || barang);

  if untuk_klien then
    kontak := sla_account_private.kontak_pengajuan_tiket();
    nama := nullif(btrim(regexp_replace(kontak->>'nama', '\s+', ' ', 'g')), '');
    nomor := public.sla_ops_phone(kontak->>'nomor');
    awal := concat_ws(E'\n', 'Assalamu''alaikum, Sahabat Alfacom.', '',
      'Tiket ' || layanan || ' Anda telah terdaftar:', '🎫 *ID Tiket:* ' || t.id_tiket);
    akhir := concat_ws(E'\n', '', 'Pantau progres ' || layanan || ' di tautan berikut.',
      'https://aplikasisla.vercel.app/?track=' || t.id_tiket,
      case when nama is not null or nomor is not null then '' end,
      '*Kepala Teknisi Kendari:* ' || nama,
      '*WhatsApp Kepala Teknisi Kendari:* +' || nomor,
      case when nomor is not null then
        'Bila ada keperluan terkait pekerjaan pada tiket ini, Anda dapat menghubungi Kepala Teknisi.' end,
      'https://wa.me/' || nomor);
  else
    awal := concat_ws(E'\n', case when pengganti then '🔄 *TUGAS PENGGANTI*' else '🆕 *TUGAS BARU*' end,
      '', 'Bismillah, antum mendapat penugasan untuk tiket *' || t.id_tiket || '*.', '',
      '🏢 *Klien:* ' || left(coalesce(t.klien_lokasi, '-'), 1000));
    akhir := concat_ws(E'\n',
      '📅 *Janji klien:* ' || to_char(janji, 'FMDD') || ' ' ||
        (array['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September',
               'Oktober','November','Desember'])[extract(month from janji)::int] ||
        to_char(janji, ' YYYY "pukul" HH24.MI') || ' WITA',
      '💼 *Sales:* ' || left(coalesce(nullif(t.sales,''), 'Tidak ada'), 1000),
      '⏳ *Target respons:* ' || coalesce(trim_scale(t.target_sla_respon_jam)::text, '1') || ' jam kerja',
      '⏳ *Target pengerjaan:* ' || left(coalesce(nullif(t.target_sla_jam, ''), '24'), 40) || ' jam kerja',
      '', 'Silakan masuk ke aplikasi untuk merespons tiket ini.', 'https://aplikasisla.vercel.app/');
  end if;

  -- Keep the tracking and contact links intact within the outbox limit.
  ruang := 6000 - length(awal) - length(akhir) - 2;
  if length(rincian) > ruang then rincian := left(rincian, ruang - 1) || '…'; end if;
  return concat_ws(E'\n', awal, rincian, akhir);
end $$;
revoke all on function sla_account_private.pesan_tiket_kendari(public.tiket,boolean,boolean)
  from public, anon, authenticated, service_role;
grant execute on function sla_account_private.pesan_tiket_kendari(public.tiket,boolean,boolean) to service_role;

-- Also used for first assignment and replacement via sla_tiket_workflow.
create or replace function sla_account_private.kepala_notif_penugasan(
  p_ticket public.tiket, p_old text, p_request uuid, p_actor text
) returns void language plpgsql security invoker set search_path = '' as $$
declare
  pesan jsonb;
  isi text := sla_account_private.pesan_tiket_kendari(p_ticket, false, cardinality(public.sla_penilaian_nama(p_old)) > 0);
begin
  select jsonb_agg(jsonb_build_object('phone', recipients.phone, 'message', isi)) into pesan
  from (
    select distinct public.sla_ops_phone(u.no_wa) as phone
    from public.users u
    where u.account_active and not u.account_sync_pending and public.sla_ops_phone(u.no_wa) ~ '^628[0-9]{7,12}$'
      and public.sla_gaji_cabang(u) = 'Kendari'
      and (lower(btrim(u.role)) in ('teknisi', 'freelance') or
        (lower(btrim(u.role)) = 'sales' and sla_account_private.work_role_enrolled(u.auth_id)))
      and lower(regexp_replace(btrim(u.nama_asli), '\s+', ' ', 'g')) = any(public.sla_penilaian_nama(p_ticket.teknisi))
      and not (lower(regexp_replace(btrim(u.nama_asli), '\s+', ' ', 'g')) = any(public.sla_penilaian_nama(p_old)))
  ) recipients;
  if pesan is not null then
    perform public.sla_ops_enqueue('kepala-teknisi:penugasan:' || p_request::text, 'Kendari', pesan,
      'kepala_teknisi_penugasan', p_actor);
  end if;
end $$;

create or replace function sla_account_private.notif_klien_tiket_kepala(t public.tiket, p_id uuid, p_actor text)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if (public.sla_ops_phone(t.no_wa_klien) ~ '^628[0-9]{7,12}$') is not true then return; end if;
  perform public.sla_ops_enqueue('tiket-kendari:klien:' || p_id, 'Kendari',
    jsonb_build_array(jsonb_build_object('phone',t.no_wa_klien,
      'message',sla_account_private.pesan_tiket_kendari(t, true))), 'client_notification', p_actor,
    jsonb_build_object('table','tiket','id',t.id_tiket,'expected',jsonb_build_object('no_wa_klien',t.no_wa_klien)));
end $$;

-- Keep the existing AFTER INSERT trigger (authenticated Kendari only).
-- Old Kepala Teknisi sessions already rely exclusively on this trigger.
create or replace function sla_account_private.notif_tiket_baru_kepala()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  actor text;
  event_id uuid := gen_random_uuid();
begin
  if sla_account_private.is_kepala_teknisi() is not true and
     (current_setting('request.path', true) ~ '(^|/)sla_input_tiket_kendari/?$'
      and sla_account_private.workspace_role() = 'admin') is not true then return new; end if;
  select username into strict actor from public.users where auth_id = auth.uid();
  if coalesce(new.teknisi, '') not in ('', 'Belum Ditugaskan') then
    perform sla_account_private.kepala_notif_penugasan(new, null, event_id, actor);
  end if;
  perform sla_account_private.notif_klien_tiket_kepala(new, event_id, actor);
  return new;
end $$;

notify pgrst, 'reload schema';
commit;
