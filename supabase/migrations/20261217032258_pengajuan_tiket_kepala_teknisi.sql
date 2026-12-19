begin;

-- The existing phone-only RPC is also used by tracking. Keep its contract intact.
create function sla_account_private.kontak_pengajuan_tiket()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('nama', nullif(btrim(u.nama_asli), ''), 'nomor', public.sla_ops_phone(u.no_wa))
  from sla_account_private.kepala_teknisi k join public.users u on u.auth_id = k.auth_id
  where k.cabang = 'Kendari' and sla_account_private.is_kepala_teknisi(k.auth_id)
    and (auth.role() = 'service_role' or (auth.uid() is not null and sla_account_private.allowed()));
$$;

create function public.sla_identitas_kepala_teknisi_tiket(p_id_tiket text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select sla_account_private.kontak_pengajuan_tiket()
  where exists (select 1 from public.tiket t where t.id_tiket = p_id_tiket
    and lower(coalesce(nullif(btrim(t.cabang), ''), 'Kendari')) = 'kendari');
$$;
revoke all on function sla_account_private.kontak_pengajuan_tiket(),
  public.sla_identitas_kepala_teknisi_tiket(text) from public, anon, authenticated, service_role;
grant execute on function sla_account_private.kontak_pengajuan_tiket(),
  public.sla_identitas_kepala_teknisi_tiket(text) to authenticated, service_role;

-- No ticket, SLA clock, grade or assignment exists until approval.
create table sla_account_private.pengajuan_tiket (
  id uuid primary key,
  pengaju uuid not null,
  nama_pengaju text not null,
  dibuat timestamptz not null default statement_timestamp(),
  data jsonb not null,
  status text not null default 'Menunggu' check (status in ('Menunggu','Diterima','Ditolak')),
  admin uuid,
  nama_admin text,
  diputuskan timestamptz,
  alasan text,
  id_tiket text,
  check ((status = 'Diterima') = (id_tiket is not null)),
  check ((status = 'Menunggu') = (diputuskan is null))
);
create index pengajuan_tiket_status on sla_account_private.pengajuan_tiket(status, dibuat desc);
alter table sla_account_private.pengajuan_tiket enable row level security;
revoke all on sla_account_private.pengajuan_tiket from public, anon, authenticated, service_role;
grant select, insert, update on sla_account_private.pengajuan_tiket to service_role;
create policy pengajuan_tiket_server on sla_account_private.pengajuan_tiket
  for all to service_role using (true) with check (true);

-- Resolve the same eligible roster at submission and approval. Reject stale selections.
create function sla_account_private.nama_usulan_tiket(p_users jsonb, p_sales boolean)
returns text language plpgsql stable security invoker set search_path = '' as $$
declare
  login text;
  nama text;
  cocok integer;
  daftar text[] := '{}';
begin
  if jsonb_typeof(p_users) is distinct from 'array' or jsonb_array_length(p_users) > 32 then
    raise exception 'Daftar petugas tidak valid.';
  end if;
  for login in select jsonb_array_elements_text(p_users) loop
    -- Legacy tickets and their WA recipients are keyed by normalized names.
    -- A second active profile with the same name would also see the assignment.
    select min(btrim(u.nama_asli)) filter (where u.username = login), count(*)
      into nama, cocok from public.users u
    where u.account_active and not u.account_sync_pending
      and lower(regexp_replace(btrim(u.nama_asli),'\s+',' ','g')) = any(public.sla_penilaian_nama(
        (select x.nama_asli from public.users x where x.username = login)))
      and case when p_sales then lower(btrim(u.role)) = 'sales'
        else public.sla_gaji_cabang(u) = 'Kendari' and
          (lower(btrim(u.role)) in ('teknisi','freelance') or
           (lower(btrim(u.role)) = 'sales' and sla_account_private.work_role_enrolled(u.auth_id))) end;
    if cocok <> 1 or coalesce(nama,'') = '' or nama ~ '[,;\r\n]' or nama = any(daftar) then
      raise exception 'Pilih sales dan teknisi Kendari dengan profil aktif dan nama unik.';
    end if;
    daftar := array_append(daftar, nama);
  end loop;
  return array_to_string(daftar, ', ');
end $$;

create function sla_account_private.notif_klien_pengajuan(t public.tiket, p_id uuid, p_actor text)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  kontak jsonb := sla_account_private.kontak_pengajuan_tiket();
  layanan text := t.jenis_layanan;
  isi text;
begin
  if public.sla_ops_phone(t.no_wa_klien) is null then return; end if;
  isi := concat_ws(E'\n', 'Assalamu''alaikum, Sahabat Alfacom.', '',
    'Tiket ' || layanan || ' Anda telah terdaftar:',
    '🎫 *ID Tiket:* ' || t.id_tiket, '📍 *Cabang:* Kendari',
    '🖨️ *Merek Mesin:* ' || nullif(t.merk_mesin,''),
    '🔢 *Serial Number:* ' || nullif(t.serial_number,''),
    case when layanan = 'instalasi' then '🛠️ *Pekerjaan:* ' else '🛠️ *Keluhan:* ' end || t.jenis_pekerjaan,
    '📦 *Kelengkapan:* ' || nullif(array_to_string(t.kelengkapan, ', '),''),
    '', 'Pantau progres ' || layanan || ' di tautan berikut.',
    'https://aplikasisla.vercel.app/?track=' || t.id_tiket,
    E'\n*Kepala Teknisi Kendari:* ' || (kontak->>'nama'),
    '*WhatsApp Kepala Teknisi Kendari:* +' || (kontak->>'nomor'),
    'https://wa.me/' || (kontak->>'nomor'));
  perform public.sla_ops_enqueue('pengajuan-tiket:klien:' || p_id, 'Kendari',
    jsonb_build_array(jsonb_build_object('phone',t.no_wa_klien,'message',isi)), 'client_notification', p_actor,
    jsonb_build_object('table','tiket','id',t.id_tiket,'expected',jsonb_build_object('no_wa_klien',t.no_wa_klien)));
end $$;

create function public.sla_pengajuan_tiket(p_actor uuid, p_session text, p_action text, p_id uuid, p_data jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  u public.users%rowtype;
  r sla_account_private.pengajuan_tiket%rowtype;
  t public.tiket%rowtype;
  peran text;
  kepala boolean;
  peninjau boolean;
  d jsonb;
  daftar jsonb;
  pesan jsonb;
  isi text;
  nomor bigint;
  barang text[];
  status_baru text;
  antre boolean;
begin
  -- Only the verified workflow Edge session can supply the actor and work session.
  if auth.role() is distinct from 'service_role' or p_actor is null then
    raise sqlstate 'PT403' using message = 'Sesi server diperlukan.';
  end if;
  select * into strict u from public.users where auth_id = p_actor and account_active and not account_sync_pending;
  peran := sla_account_private.work_role_actor(p_actor, u.role, p_session);
  kepala := peran = 'teknisi' and sla_account_private.is_kepala_teknisi(p_actor);
  peninjau := peran = 'admin' and lower(btrim(u.role)) = 'admin'
    and lower(coalesce(nullif(btrim(u.hak_akses_cabang),''), btrim(u.cabang),'')) in ('kendari','semua');
  if not coalesce(kepala or peninjau,false) then
    raise sqlstate 'PT403' using message = 'Anda tidak memiliki akses pengajuan tiket Kendari.';
  end if;

  if p_action = 'listRequests' then
    select coalesce(jsonb_agg(to_jsonb(x) order by (x.status='Menunggu') desc, x.dibuat desc),'[]') into daftar
    from (
      select id, nama_pengaju, dibuat, status, id_tiket, nama_admin, diputuskan, alasan,
             data - 'teknisi' - 'sales' as data
      from sla_account_private.pengajuan_tiket
      where (peninjau or pengaju = p_actor)
        and (status = 'Menunggu' or diputuskan >= statement_timestamp() - interval '90 days')
    ) x;
    return jsonb_build_object('status','sukses','data',daftar);
  end if;
  if p_id is null or jsonb_typeof(p_data) is distinct from 'object' then raise exception 'Pengajuan tidak valid.'; end if;

  if p_action = 'submitRequest' and kepala then
    if p_data - array['klien_lokasi','no_wa_klien','jenis_layanan','jenis_pekerjaan','no_transaksi',
       'target_sla_jam','target_sla_respon_jam','grade','teknisi','sales','merk_mesin','serial_number',
       'kelengkapan','alasan_serial','jadwal_klien','konfirmasi_jadwal_klien'] <> '{}'::jsonb
       or exists (select 1 from jsonb_each(p_data) where key not in ('teknisi','sales','kelengkapan')
                  and jsonb_typeof(value) not in ('string','number')) then
      raise exception 'Kolom pengajuan tidak valid.';
    end if;
    d := jsonb_build_object(
      'klien_lokasi', btrim(p_data->>'klien_lokasi'), 'no_wa_klien', public.sla_ops_phone(p_data->>'no_wa_klien'),
      'jenis_layanan', p_data->>'jenis_layanan', 'jenis_pekerjaan', btrim(p_data->>'jenis_pekerjaan'),
      'target_sla_jam', (p_data->>'target_sla_jam')::numeric, 'target_sla_respon_jam', (p_data->>'target_sla_respon_jam')::numeric,
      'no_transaksi', btrim(coalesce(p_data->>'no_transaksi','')), 'grade', nullif(p_data->>'grade',''),
      'merk_mesin', nullif(btrim(p_data->>'merk_mesin'),''), 'serial_number', upper(nullif(btrim(p_data->>'serial_number'),'')),
      'alasan_serial', btrim(p_data->>'alasan_serial'), 'kelengkapan', coalesce(p_data->'kelengkapan','[]'),
      'jadwal_klien', nullif(p_data->>'jadwal_klien','')::timestamptz, 'konfirmasi_jadwal_klien', btrim(p_data->>'konfirmasi_jadwal_klien'),
      'teknisi', coalesce(p_data->'teknisi','[]'), 'sales', coalesce(p_data->'sales','[]'));
    if length(coalesce(d->>'klien_lokasi','')) not between 1 and 300
      or length(coalesce(d->>'jenis_pekerjaan','')) not between 1 and 2000
      or coalesce(d->>'jenis_layanan','') not in ('perbaikan','instalasi')
      or coalesce((d->>'target_sla_jam')::numeric,0) not between 0.1 and 1000
      or coalesce((d->>'target_sla_respon_jam')::numeric,0) not between 0.1 and 1000
      or length(d->>'no_transaksi') > 120 or length(d->>'merk_mesin') > 80
      or length(d->>'serial_number') > 120 or length(d->>'alasan_serial') > 1000
      or (coalesce(btrim(p_data->>'no_wa_klien'),'') <> '' and d->>'no_wa_klien' is null) then
      raise exception 'Periksa klien, WhatsApp, layanan, pekerjaan, perangkat dan target SLA.';
    end if;
    if d->>'grade' not in ('D','C','B','A','S') then raise exception 'Grade tidak valid.'; end if;
    if d->>'grade' is not null and lower(d->>'no_transaksi') in ('garansi','free','gratis') then
      raise exception 'Kosongkan grade untuk garansi atau layanan gratis.';
    end if;
    if d->>'jadwal_klien' is not null and (not isfinite((d->>'jadwal_klien')::timestamptz)
       or (d->>'jadwal_klien')::timestamptz <= statement_timestamp()
       or length(coalesce(d->>'konfirmasi_jadwal_klien','')) not between 1 and 500) then
      raise exception 'Periksa jadwal mendatang dan konfirmasi klien.';
    end if;
    if jsonb_typeof(d->'kelengkapan') <> 'array' or jsonb_array_length(d->'kelengkapan') > 30
      or (jsonb_array_length(d->'kelengkapan') > 0 and d->>'merk_mesin' is null)
      or exists (select 1 from jsonb_array_elements(d->'kelengkapan') a
        where jsonb_typeof(a) <> 'string' or length(btrim(a #>> '{}')) not between 1 and 80 or (a #>> '{}') ~ '[\r\n]') then
      raise exception 'Isi merek mesin dan maksimal 30 barang, masing-masing 1–80 karakter.';
    end if;
    d := d || jsonb_build_object('nama_teknisi',sla_account_private.nama_usulan_tiket(d->'teknisi',false),
                                 'nama_sales',sla_account_private.nama_usulan_tiket(d->'sales',true));
    insert into sla_account_private.pengajuan_tiket(id,pengaju,nama_pengaju,data)
    values (p_id,p_actor,u.nama_asli,d) on conflict (id) do nothing returning * into r;
    if not found then
      select * into strict r from sla_account_private.pengajuan_tiket where id = p_id;
      if r.pengaju <> p_actor or r.data <> d then raise exception 'ID pengajuan telah digunakan.'; end if;
      return jsonb_build_object('status','sukses','keputusan',r.status,'replayed',true);
    end if;

    isi := concat_ws(E'\n', '📋 *PENGAJUAN TIKET KENDARI*', '',
      'Kepala Teknisi: ' || u.nama_asli, 'Klien: ' || (d->>'klien_lokasi'),
      'Layanan: ' || (d->>'jenis_layanan'), 'Pekerjaan: ' || left(d->>'jenis_pekerjaan',500),
      'Usulan grade: ' || coalesce(d->>'grade','Belum diusulkan'),
      'Usulan teknisi: ' || coalesce(nullif(d->>'nama_teknisi',''),'Belum diusulkan'), '',
      'Buka menu *Tiket* → *Pengajuan Tiket* untuk menerima atau menolak.',
      'https://aplikasisla.vercel.app/');
    select jsonb_agg(distinct jsonb_build_object('phone',public.sla_ops_phone(a.no_wa),'message',isi))
    into pesan from public.users a
    where lower(btrim(a.role)) = 'admin' and a.account_active and not a.account_sync_pending
      and lower(coalesce(nullif(btrim(a.hak_akses_cabang),''), btrim(a.cabang),'')) in ('kendari','semua')
      and public.sla_ops_phone(a.no_wa) is not null;
    antre := pesan is not null;
    if antre then
      perform public.sla_ops_enqueue('pengajuan-tiket:admin:' || p_id,'Kendari',pesan,'pengajuan_tiket',u.username);
    end if;
    return jsonb_build_object('status','sukses','keputusan',r.status,'waAdmin',antre);
  end if;

  if not coalesce(peninjau,false) or p_action is null or p_action not in ('approveRequest','rejectRequest') then
    raise sqlstate 'PT403' using message = 'Hanya Admin Kendari dapat menerima atau menolak pengajuan.';
  end if;
  select * into r from sla_account_private.pengajuan_tiket where id = p_id for update;
  if not found then raise exception 'Pengajuan tidak ditemukan.'; end if;
  if r.pengaju = p_actor then raise exception 'Pengaju tidak dapat memutuskan pengajuan sendiri.'; end if;
  status_baru := case when p_action = 'approveRequest' then 'Diterima' else 'Ditolak' end;
  if r.status <> 'Menunggu' then
    if r.status <> status_baru then raise exception 'Pengajuan sudah diputuskan. Muat ulang daftar.'; end if;
    return jsonb_build_object('status','sukses','keputusan',r.status,'idTiket',r.id_tiket,'replayed',true);
  end if;
  d := r.data;
  if status_baru = 'Ditolak' then
    r.alasan := nullif(btrim(p_data->>'alasan'),'');
    if length(r.alasan) > 500 then raise exception 'Alasan penolakan maksimal 500 karakter.'; end if;
  else
    if sla_account_private.nama_usulan_tiket(d->'teknisi',false) <> d->>'nama_teknisi'
      or sla_account_private.nama_usulan_tiket(d->'sales',true) <> d->>'nama_sales' then
      raise exception 'Nama petugas berubah. Minta pengajuan baru.';
    end if;
    -- Allocate only at approval. Concurrent ordinary ticket inserts still use the same PK.
    perform pg_advisory_xact_lock(hashtext('pengajuan-tiket-kendari'));
    select coalesce(max(substring(id_tiket from 5)::bigint),0) + 1 into nomor
      from public.tiket where id_tiket ~ '^TKT-[0-9]{1,17}$';
    barang := array(select jsonb_array_elements_text(d->'kelengkapan'));
    loop
      r.id_tiket := 'TKT-' || lpad(nomor::text,greatest(3,length(nomor::text)),'0');
      insert into public.tiket (id_tiket, cabang, admin_sla, waktu_lapor, status, no_transaksi, klien_lokasi,
        jenis_layanan, jenis_pekerjaan, no_wa_klien, target_sla_jam, target_sla_respon_jam, teknisi, sales,
        merk_mesin, serial_number, pemeriksaan_serial, kelengkapan, jadwal_klien, konfirmasi_jadwal_klien,
        status_sla, status_sla_respon, status_peringatan, keterangan, poin_performa, veto_admin)
      values (r.id_tiket,'Kendari','admin',statement_timestamp(),'Menunggu',d->>'no_transaksi',d->>'klien_lokasi',
        d->>'jenis_layanan',d->>'jenis_pekerjaan',coalesce(d->>'no_wa_klien',''),d->>'target_sla_jam',
        (d->>'target_sla_respon_jam')::numeric,coalesce(nullif(d->>'nama_teknisi',''),'Belum Ditugaskan'),d->>'nama_sales',
        d->>'merk_mesin',d->>'serial_number',jsonb_build_object('alasan_servis_biasa',d->>'alasan_serial'),barang,
        (d->>'jadwal_klien')::timestamptz,d->>'konfirmasi_jadwal_klien',
        case when d->>'nama_teknisi' = '' then 'BELUM DIMULAI' else 'AMAN' end,'AMAN','','',0,'Tidak')
      on conflict (id_tiket) do nothing returning * into t;
      exit when found;
      nomor := nomor + 1;
    end loop;
    if d->>'grade' is not null then
      perform public.sla_penilaian_tiket(p_actor,t.id_tiket,'proposeGrade',0,
        jsonb_build_object('grade',d->>'grade','workSessionId',p_session,
          'reason',left('Usulan ' || r.nama_pengaju || ' disetujui berdasarkan pekerjaan ' || t.jenis_pekerjaan,2000)));
    end if;
    if d->>'nama_teknisi' <> '' then
      perform sla_account_private.kepala_notif_penugasan(t,null,p_id,u.username);
    end if;
    perform sla_account_private.notif_klien_pengajuan(t,p_id,u.username);
  end if;
  update sla_account_private.pengajuan_tiket set status = status_baru, admin = p_actor,
    nama_admin = u.nama_asli, diputuskan = statement_timestamp(), alasan = r.alasan, id_tiket = r.id_tiket
    where id = p_id;
  return jsonb_build_object('status','sukses','keputusan',status_baru,'idTiket',r.id_tiket);
end $$;

revoke all on function sla_account_private.nama_usulan_tiket(jsonb,boolean),
  sla_account_private.notif_klien_pengajuan(public.tiket,uuid,text),
  public.sla_pengajuan_tiket(uuid,text,text,uuid,jsonb) from public, anon, authenticated, service_role;
grant execute on function sla_account_private.nama_usulan_tiket(jsonb,boolean),
  sla_account_private.notif_klien_pengajuan(public.tiket,uuid,text),
  public.sla_pengajuan_tiket(uuid,text,text,uuid,jsonb) to service_role;

notify pgrst, 'reload schema';
commit;
