-- Optional installation point; existing rows remain NULL, with no historical updates.
alter table public.tiket add column if not exists lokasi_pemasangan_latitude double precision,
 add column if not exists lokasi_pemasangan_longitude double precision,
 add column if not exists verifikasi_lokasi_mulai jsonb;
alter table public.tiket add constraint sla_koordinat_pemasangan_valid check (
 (lokasi_pemasangan_latitude is null and lokasi_pemasangan_longitude is null) or
 (lokasi_pemasangan_latitude is not null and lokasi_pemasangan_longitude is not null
  and lokasi_pemasangan_latitude between -90 and 90 and lokasi_pemasangan_longitude between -180 and 180));

create or replace function public.sla_jaga_lokasi_pemasangan()
returns trigger language plpgsql security invoker set search_path='' as $$
declare changed boolean; starting boolean; u public.users%rowtype; access text;
begin
 changed:=case when tg_op='INSERT' then new.lokasi_pemasangan_latitude is not null or new.lokasi_pemasangan_longitude is not null
  else new.lokasi_pemasangan_latitude is distinct from old.lokasi_pemasangan_latitude or new.lokasi_pemasangan_longitude is distinct from old.lokasi_pemasangan_longitude end;
 starting:=lower(btrim(new.status))='on progress' and new.lokasi_pemasangan_latitude is not null
  and case when tg_op='INSERT' then true else lower(btrim(old.status)) is distinct from 'on progress' end;
 if current_user not in ('postgres','service_role') then
  if (tg_op='INSERT' and new.verifikasi_lokasi_mulai is not null) or
   (tg_op='UPDATE' and new.verifikasi_lokasi_mulai is distinct from old.verifikasi_lokasi_mulai) then raise exception 'Bukti lokasi hanya dapat dicatat oleh layanan tiket.'; end if;
  if changed or starting then
   select * into strict u from public.users where auth_id=auth.uid();
   access:=lower(coalesce(nullif(btrim(u.hak_akses_cabang),''),u.cabang,''));
   if changed and coalesce(lower(u.role),'') not in ('admin','admin_raha','manager','direktur') then raise exception 'Koordinat pemasangan hanya dapat diatur admin atau manajemen.'; end if;
   if access not in ('kendari','raha','semua') or (access<>'semua' and (access<>lower(coalesce(new.cabang,'Kendari')) or (tg_op='UPDATE' and access<>lower(coalesce(old.cabang,'Kendari'))))) then raise exception 'Cabang tiket di luar hak akses.'; end if;
   if starting and coalesce(lower(u.role),'') not in ('admin','admin_raha','manager','direktur') then raise exception 'Gunakan pemeriksaan lokasi untuk beralih ke On Progress dalam radius 100 meter.'; end if;
  end if;
 end if;
 if changed then new.verifikasi_lokasi_mulai:=null; end if;
 return new;
end $$;
revoke all on function public.sla_jaga_lokasi_pemasangan() from public,anon,authenticated;
create trigger sla_jaga_lokasi_pemasangan before insert or update on public.tiket for each row execute function public.sla_jaga_lokasi_pemasangan();

-- Called only by the Edge service after the existing Auth + active-session check.
create or replace function public.sla_mulai_tiket_di_lokasi(p_auth_id uuid,p_id_tiket text,p_revision integer,p_request_id uuid,p_patch jsonb,p_location jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare u public.users%rowtype; t public.tiket%rowtype; n public.tiket%rowtype; access text; key text;
 latitude double precision; longitude double precision; accuracy double precision; captured timestamptz; distance double precision; fingerprint text;
begin
 if current_user not in ('postgres','service_role') or p_auth_id is null then raise exception 'Sesi server diperlukan.'; end if;
 if p_id_tiket is null or p_id_tiket !~ '^TKT-[A-Za-z0-9-]+$' or p_request_id is null or p_revision is null or p_revision<0
  or jsonb_typeof(p_patch) is distinct from 'object' or jsonb_typeof(p_location) is distinct from 'object' then raise exception 'Permintaan lokasi tiket tidak valid.'; end if;
 select * into strict u from public.users where auth_id=p_auth_id;
 select * into strict t from public.tiket where id_tiket=p_id_tiket for update;
 access:=lower(coalesce(nullif(btrim(u.hak_akses_cabang),''),u.cabang,''));
 if access not in ('kendari','raha','semua') or (access<>'semua' and access<>lower(coalesce(t.cabang,'Kendari'))) then raise exception 'Cabang tiket di luar hak akses.'; end if;
 if coalesce(lower(u.role),'') not in ('teknisi','freelance') or not coalesce(lower(regexp_replace(btrim(u.nama_asli),'\s+',' ','g'))=any(public.sla_penilaian_nama(t.teknisi)),false) then raise exception 'Hanya teknisi yang ditugaskan dapat memulai tiket ini.'; end if;
 for key in select jsonb_object_keys(p_patch) loop
  if not key=any(array['status','keterangan','deskripsi_pekerjaan_ba','nama_customer','kritik_saran','tanda_tangan','cabang','admin_sla','waktu_respon','status_sla_respon','waktu_selesai','status_sla']) then raise exception 'Kolom tidak diizinkan: %',key; end if;
 end loop;
 if p_patch->>'status' is distinct from 'On Progress' then raise exception 'Pemeriksaan lokasi hanya untuk status On Progress.'; end if;
 fingerprint:=md5(jsonb_build_object('patch',p_patch,'location',p_location)::text);
 if t.verifikasi_lokasi_mulai->>'request_id'=p_request_id::text then
  if t.verifikasi_lokasi_mulai->>'actor_auth_id' is distinct from p_auth_id::text or t.verifikasi_lokasi_mulai->>'fingerprint' is distinct from fingerprint then raise exception 'ID permintaan sudah dipakai untuk data berbeda.'; end if;
  return jsonb_build_object('status','sukses','replayed',true,'data',jsonb_build_array(to_jsonb(t)));
 end if;
 if t.versi_workflow<>p_revision then raise exception 'Tiket sudah berubah. Muat ulang sebelum menyimpan agar riwayat tidak tertimpa.'; end if;
 if t.lokasi_pemasangan_latitude is null or t.lokasi_pemasangan_longitude is null then raise exception 'Titik pemasangan berubah. Muat ulang tiket sebelum memulai.'; end if;
 if t.status in ('Cancel','Batal','Selesai','Closed','On Progress') then raise exception 'Status tiket sudah berubah atau tidak dapat dimulai.'; end if;
 if jsonb_typeof(p_location->'latitude') is distinct from 'number' or jsonb_typeof(p_location->'longitude') is distinct from 'number'
  or jsonb_typeof(p_location->'accuracy') is distinct from 'number' or jsonb_typeof(p_location->'capturedAt') is distinct from 'string' then raise exception 'Lokasi GPS tidak valid.'; end if;
 latitude:=(p_location->>'latitude')::double precision;longitude:=(p_location->>'longitude')::double precision;accuracy:=(p_location->>'accuracy')::double precision;captured:=(p_location->>'capturedAt')::timestamptz;
 if not(latitude between -90 and 90 and longitude between -180 and 180 and accuracy between 0 and 100)
  or not(captured between statement_timestamp()-interval '2 minutes' and statement_timestamp()+interval '30 seconds') then raise exception 'Lokasi GPS kedaluwarsa atau belum akurat. Aktifkan lokasi presisi dan coba lagi.'; end if;
 -- Haversine in meters, capped for floating point roundoff. Radius is inclusive.
 distance:=2*6371000*asin(sqrt(least(1.0,greatest(0.0,power(sin(radians(latitude-t.lokasi_pemasangan_latitude)/2),2)
  +cos(radians(t.lokasi_pemasangan_latitude))*cos(radians(latitude))*power(sin(radians(longitude-t.lokasi_pemasangan_longitude)/2),2)))));
 if distance>100 then raise exception 'Belum bisa On Progress: jarak Anda sekitar % meter dari lokasi pemasangan. Mendekat hingga maksimal 100 meter lalu coba lagi.',ceil(distance)::text; end if;
 n:=jsonb_populate_record(t,p_patch);
 if coalesce(n.cabang,'Kendari') is distinct from coalesce(t.cabang,'Kendari') then raise exception 'Cabang tiket tidak dapat dipindahkan melalui form ini.'; end if;
 if length(coalesce(t.tanda_tangan,''))>50 and (n.tanda_tangan is distinct from t.tanda_tangan or nullif(t.nama_customer,'') is not null and n.nama_customer is distinct from t.nama_customer) then raise exception 'Nama PIC dan tanda tangan tersimpan tetap dikunci.'; end if;
 if t.waktu_respon is null and t.status in ('Menunggu','Claim Garansi') then n.waktu_respon:=statement_timestamp();n.status_sla_respon:=case when t.tenggat_respon is not null and statement_timestamp()>t.tenggat_respon then 'GAGAL' else 'TERPENUHI' end;
 else n.waktu_respon:=t.waktu_respon;n.status_sla_respon:=t.status_sla_respon;end if;
 update public.tiket set status='On Progress',keterangan=n.keterangan,deskripsi_pekerjaan_ba=n.deskripsi_pekerjaan_ba,nama_customer=n.nama_customer,kritik_saran=n.kritik_saran,tanda_tangan=n.tanda_tangan,
  admin_sla=n.admin_sla,waktu_respon=n.waktu_respon,status_sla_respon=n.status_sla_respon,waktu_selesai=null,status_sla=case when t.tenggat_waktu<statement_timestamp() then 'TERLAMBAT' else 'AMAN' end,
  verifikasi_lokasi_mulai=jsonb_build_object('request_id',p_request_id,'actor_auth_id',p_auth_id,'actor',u.username,'at',statement_timestamp(),'captured_at',captured,
   'latitude',latitude,'longitude',longitude,'accuracy_m',accuracy,'distance_m',distance,'radius_m',100,'target_latitude',t.lokasi_pemasangan_latitude,'target_longitude',t.lokasi_pemasangan_longitude,'fingerprint',fingerprint)
 where id_tiket=p_id_tiket returning * into t;
 return jsonb_build_object('status','sukses','replayed',false,'data',jsonb_build_array(to_jsonb(t)));
end $$;
revoke all on function public.sla_mulai_tiket_di_lokasi(uuid,text,integer,uuid,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.sla_mulai_tiket_di_lokasi(uuid,text,integer,uuid,jsonb,jsonb) to service_role;

-- Append only the installation point to the existing small, RLS-respecting view.
do $$
declare columns_sql text; definition text; signature regprocedure:=to_regprocedure('public.sla_tiket_workflow(uuid,text,text,integer,uuid,jsonb,jsonb)');
begin
 if to_regclass('public.sla_tiket_workspace') is not null then
  select string_agg(case column_name
   when 'has_tanda_tangan' then 'length(coalesce(t.tanda_tangan,''''))>50 as has_tanda_tangan'
   when 'has_bukti_banding' then 'length(coalesce(t.bukti_banding,''''))>0 as has_bukti_banding'
   else format('t.%I',column_name) end,',' order by ordinal_position) into columns_sql
  from information_schema.columns where table_schema='public' and table_name='sla_tiket_workspace';
  execute 'create or replace view public.sla_tiket_workspace with (security_invoker=true) as select '
   ||columns_sql||',t.lokasi_pemasangan_latitude,t.lokasi_pemasangan_longitude from public.tiket t';
  revoke all on public.sla_tiket_workspace from public,anon,authenticated,service_role;
  grant select on public.sla_tiket_workspace to authenticated,service_role;
 end if;
 -- Preserve the installed workflow (including SN), adding two editable columns only.
 if signature is not null then
  definition:=pg_get_functiondef(signature);
  if position('allowed:=array[''no_transaksi''' in definition)=0 and position('allowed:=array[''serial_number''' in definition)=0 then raise exception 'Tinjau alur pergantian sebelum migrasi koordinat.'; end if;
  if position('no_transaksi=n.no_transaksi' in definition)=0 then raise exception 'Tinjau penyimpanan pergantian sebelum migrasi koordinat.'; end if;
  definition:=replace(definition,'''no_transaksi'',''target_sla_jam''','''lokasi_pemasangan_latitude'',''lokasi_pemasangan_longitude'',''no_transaksi'',''target_sla_jam''');
  definition:=replace(definition,'no_transaksi=n.no_transaksi','lokasi_pemasangan_latitude=n.lokasi_pemasangan_latitude,lokasi_pemasangan_longitude=n.lokasi_pemasangan_longitude,no_transaksi=n.no_transaksi');
  execute definition;
 end if;
end $$;
notify pgrst,'reload schema';
