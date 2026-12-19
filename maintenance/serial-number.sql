-- Optional device serial numbers. No historical SN inference or warranty mutation.
alter table public.tiket add column if not exists serial_number text;
alter table public.tiket add column if not exists pemeriksaan_serial jsonb;
create index if not exists sla_tiket_serial_number on public.tiket (upper(btrim(serial_number))) where serial_number is not null;

-- Existing lightweight views have a fixed projection. Append fields without moving
-- their attachment flags or enabling writes, and retain the underlying table RLS.
do $$
declare columns_sql text;
begin
 if to_regclass('public.sla_tiket_workspace') is not null then
  select string_agg(case column_name
   when 'has_tanda_tangan' then 'length(coalesce(t.tanda_tangan,''''))>50 as has_tanda_tangan'
   when 'has_bukti_banding' then 'length(coalesce(t.bukti_banding,''''))>0 as has_bukti_banding'
   else format('t.%I',column_name) end,',' order by ordinal_position) into columns_sql
  from information_schema.columns where table_schema='public' and table_name='sla_tiket_workspace'
   and column_name not in ('serial_number','pemeriksaan_serial');
  execute 'create or replace view public.sla_tiket_workspace with (security_invoker=true) as select '
   ||columns_sql||',t.serial_number,t.pemeriksaan_serial from public.tiket t';
  revoke all on public.sla_tiket_workspace from public,anon,authenticated,service_role;
  grant select on public.sla_tiket_workspace to authenticated,service_role;
 end if;
end $$;

create or replace function public.sla_riwayat_serial_perangkat(p_serial_number text,p_exclude_ticket text default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare sn text:=upper(btrim(p_serial_number)); tickets jsonb; warranties jsonb; access text; actor_role text;
begin
 if nullif(sn,'') is null or length(sn)>120 then raise exception 'SN harus diisi dan maksimal 120 karakter.'; end if;
 -- Uses the caller's existing branch/role RLS; never bypasses it to search another branch.
 if current_user not in ('postgres','service_role') then
  if not public.sla_assert_account_session() then raise exception 'Sesi tidak aktif.'; end if;
  select lower(coalesce(nullif(btrim(u.hak_akses_cabang),''),u.cabang,'')),lower(btrim(u.role))
   into strict access,actor_role from public.users u where u.auth_id=auth.uid();
  if actor_role='sales' then access:='semua'; end if;
  if actor_role='logistik' or access not in ('kendari','raha','semua') then raise exception 'Riwayat SN tidak tersedia untuk hak akses akun ini.'; end if;
 end if;
 select coalesce(jsonb_agg(jsonb_build_object('id_tiket',t.id_tiket,'cabang',t.cabang,'status',t.status,
  'jenis_pekerjaan',t.jenis_pekerjaan,'waktu_lapor',t.waktu_lapor,'waktu_selesai',t.waktu_selesai)
  order by coalesce(t.waktu_selesai,t.waktu_lapor) desc nulls last,t.id_tiket),'[]'::jsonb)
 into tickets from public.tiket t where upper(btrim(t.serial_number))=sn and t.id_tiket is distinct from p_exclude_ticket
  and (access is null or access='semua' or lower(coalesce(t.cabang,'Kendari'))=access);

 with matched as (
  select t.id_tiket,t.cabang,t.garansi_asal,t.referensi_tiket_asal from public.tiket t
  where upper(btrim(t.serial_number))=sn
   and (access is null or access='semua' or lower(coalesce(t.cabang,'Kendari'))=access)
 ), cards as (
  select distinct g.* from public.garansi g join matched t on coalesce(t.cabang,'Kendari')=coalesce(g.cabang,'Kendari')
   and (g.referensi_tiket_nota=t.id_tiket or g.id_garansi=t.garansi_asal)
 ), items as (
  select g.*,case when g.garansi_hangus_pada is not null
    or (g.waktu_siap_diambil is not null and public.sla_hari_penitipan(g.waktu_siap_diambil,coalesce(g.waktu_diambil,statement_timestamp()))>7
     and (g.waktu_diambil is not null or g.status in ('Masa Tunggu','Belum Diambil'))) then true else false end forfeited,
   case when jsonb_array_length(coalesce(g.item_garansi,'[]'::jsonb))>0 then g.item_garansi
    else jsonb_build_array(jsonb_build_object('id','legacy','nama',g.barang_jasa,'durasi_hari',g.durasi_hari,'status',g.status,
      'tanggal_mulai',g.tanggal_mulai,'tanggal_habis',g.tanggal_habis)) end coverage
  from cards g
 ), results as (
  select g.*,coalesce((select jsonb_agg(i) from jsonb_array_elements(g.coverage) i
   where not g.forfeited and i->>'status'='Aktif' and coalesce((i->>'durasi_hari')::integer,0)>0
    and nullif(i->>'tanggal_mulai','')::timestamptz<=statement_timestamp()
    and nullif(i->>'tanggal_habis','')::timestamptz>statement_timestamp()),'[]'::jsonb) active
  from items g
 ) select coalesce(jsonb_agg(jsonb_build_object('id_garansi',g.id_garansi,'referensi_tiket_nota',g.referensi_tiket_nota,
   'cabang',g.cabang,'barang_jasa',g.barang_jasa,'status',g.status,'durasi_hari',g.durasi_hari,
   'tanggal_mulai',g.tanggal_mulai,'tanggal_habis',g.tanggal_habis,'item_garansi',g.item_garansi,
   'waktu_siap_diambil',g.waktu_siap_diambil,'waktu_diambil',g.waktu_diambil,'garansi_hangus_pada',g.garansi_hangus_pada,
   'tiket_klaim_garansi',g.tiket_klaim_garansi,'riwayat_klaim_item',g.riwayat_klaim_item,
   'active_items',g.active,'status_efektif',case when g.forfeited then 'Hangus (Lewat 7 Hari)'
    when jsonb_array_length(g.active)>0 then 'Aktif'
    when g.status in ('Masa Tunggu','Belum Diambil') then 'Masa Tunggu'
    when g.status='Aktif' then 'Habis (Expired)' else g.status end) order by g.id_garansi),'[]'::jsonb)
 into warranties from results g;
 return jsonb_build_object('serial_number',sn,'checked_at',statement_timestamp(),'tickets',tickets,'warranties',warranties);
end $$;
revoke all on function public.sla_riwayat_serial_perangkat(text,text) from public,anon;
grant execute on function public.sla_riwayat_serial_perangkat(text,text) to authenticated,service_role;

create or replace function public.sla_jaga_serial_perangkat()
returns trigger language plpgsql security invoker set search_path='' as $$
declare source_sn text; check_data jsonb; reason text;
begin
 -- Claim tickets inherit identity inside the existing claim transaction.
 if tg_op='INSERT' and new.garansi_asal is not null and new.referensi_tiket_asal is not null then
  select t.serial_number into source_sn from public.tiket t where t.id_tiket=new.referensi_tiket_asal
   and coalesce(t.cabang,'Kendari')=coalesce(new.cabang,'Kendari');
  new.serial_number:=coalesce(nullif(btrim(new.serial_number),''),source_sn);
 end if;
 new.serial_number:=nullif(upper(btrim(new.serial_number)),'');
 if length(new.serial_number)>120 then raise exception 'SN maksimal 120 karakter.'; end if;
 if new.serial_number is null then new.pemeriksaan_serial:=null; return new; end if;
 if tg_op='UPDATE' and new.serial_number is not distinct from old.serial_number and new.pemeriksaan_serial is not distinct from old.pemeriksaan_serial then return new; end if;
 if new.pemeriksaan_serial is not null and jsonb_typeof(new.pemeriksaan_serial)<>'object' then raise exception 'Pemeriksaan SN tidak valid.'; end if;
 reason:=btrim(coalesce(new.pemeriksaan_serial->>'alasan_servis_biasa',''));
 if length(reason)>1000 then raise exception 'Alasan servis biasa maksimal 1000 karakter.'; end if;
 if new.garansi_asal is not null then
  new.pemeriksaan_serial:=jsonb_build_object('status','klaim_garansi','dicatat_pada',statement_timestamp());return new;
 end if;
 -- A failed lookup must not prevent ordinary ticket intake. Never trust a client-provided checked badge.
 begin
  check_data:=public.sla_riwayat_serial_perangkat(new.serial_number,new.id_tiket);
 exception when others then check_data:=null;
 end;
 if check_data is not null and (exists(select 1 from jsonb_array_elements(check_data->'warranties') g where jsonb_array_length(g->'active_items')>0 and coalesce(g->>'cabang','Kendari')=coalesce(new.cabang,'Kendari'))
  or exists(select 1 from jsonb_array_elements(check_data->'tickets') t where coalesce(t->>'status','') not in ('Selesai','Closed','Cancel','Batal') and coalesce(t->>'cabang','Kendari')=coalesce(new.cabang,'Kendari')))
  and length(reason)<5 then raise exception 'SN memiliki garansi aktif atau tiket berjalan. Isi alasan servis biasa minimal 5 karakter.'; end if;
 new.pemeriksaan_serial:=jsonb_build_object('status',case when check_data is null then 'belum_terverifikasi' else 'terverifikasi' end,
  'alasan_servis_biasa',reason,'diperiksa_pada',check_data->'checked_at','dicatat_pada',statement_timestamp());
 return new;
end $$;
revoke all on function public.sla_jaga_serial_perangkat() from public,anon,authenticated;
drop trigger if exists sla_jaga_serial_perangkat on public.tiket;
create trigger sla_jaga_serial_perangkat before insert or update of serial_number,pemeriksaan_serial on public.tiket
 for each row execute function public.sla_jaga_serial_perangkat();

-- Extend the existing atomic replacement function without changing its current policy/logic.
do $$
declare definition text; signature regprocedure:=to_regprocedure('public.sla_tiket_workflow(uuid,text,text,integer,uuid,jsonb,jsonb)');
begin
 if signature is not null then
  definition:=pg_get_functiondef(signature);
  if position('''serial_number''' in definition)=0 then
   if position('allowed:=array[''no_transaksi''' in definition)=0 or position('no_transaksi=n.no_transaksi' in definition)=0 then
    raise exception 'Alur pergantian tiket berubah; tinjau integrasi SN sebelum migrasi.';
   end if;
   definition:=replace(definition,'allowed:=array[''no_transaksi''','allowed:=array[''serial_number'',''pemeriksaan_serial'',''no_transaksi''');
   definition:=replace(definition,'no_transaksi=n.no_transaksi','serial_number=n.serial_number,pemeriksaan_serial=n.pemeriksaan_serial,no_transaksi=n.no_transaksi');
   execute definition;
  end if;
 end if;
end $$;
notify pgrst,'reload schema';
