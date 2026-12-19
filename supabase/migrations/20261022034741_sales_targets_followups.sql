begin;
create schema if not exists sla_sales_private;
revoke all on schema sla_sales_private from public,anon;
grant usage on schema sla_sales_private to authenticated,service_role;

-- Current database profiles and active sessions are the authority, never browser claims.
create function sla_sales_private.can_scope(p_cabang text,p_owner text default null,p_manage boolean default false)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare u public.users%rowtype; r text;
begin
 if auth.uid() is null or not sla_account_private.allowed() then return false; end if;
 if (select count(*) from public.users where auth_id=auth.uid())<>1 then return false; end if;
 select * into u from public.users where auth_id=auth.uid(); r:=lower(trim(u.role));
 if p_cabang not in ('Kendari','Raha') or r not in ('admin','admin_raha','manager','direktur','sales') then return false; end if;
 if r='admin_raha' and p_cabang<>'Raha' then return false; end if;
 if coalesce(nullif(u.hak_akses_cabang,''),u.cabang,'') not in ('Semua',p_cabang) then return false; end if;
 if r<>'sales' then return true; end if;
 if p_manage or p_owner is null then return false; end if;
 return exists(select 1 from regexp_split_to_table(p_owner,'\s*,\s*') n where lower(trim(n)) in (lower(trim(u.username)),lower(trim(u.nama_asli))));
end $$;
create function sla_sales_private.can_prospect(p_id text,p_cabang text)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.prospek p where p.id_prospek=p_id and coalesce(p.cabang,'Kendari')=p_cabang
 and sla_sales_private.can_scope(p_cabang,p.sales_penanggung_jawab));
$$;
revoke all on function sla_sales_private.can_scope(text,text,boolean),sla_sales_private.can_prospect(text,text) from public,anon;
grant execute on function sla_sales_private.can_scope(text,text,boolean),sla_sales_private.can_prospect(text,text) to authenticated,service_role;

create table public.sla_sales_targets(
 cabang text not null check(cabang in ('Kendari','Raha')),periode text not null check(periode ~ '^\d{4}-(0[1-9]|1[0-2])$'),
 username text not null references public.users(username),omzet numeric(18,0) not null check(omzet>0),
 konversi numeric(5,2) not null check(konversi>0 and konversi<=100),followup_harian integer not null check(followup_harian between 1 and 999),
 bukti_wajib boolean not null default true,updated_by uuid not null,updated_at timestamptz not null default now(),
 primary key(cabang,periode,username)
);
create table public.sla_sales_followups(
 id uuid primary key,id_prospek text not null references public.prospek(id_prospek) on delete cascade,
 cabang text not null check(cabang in ('Kendari','Raha')),username text not null,author_auth_id uuid not null,nama_sales text not null,
 waktu_kontak timestamptz not null,kanal text not null check(kanal in ('WhatsApp','Telepon','Kunjungan','Email')),
 hasil text not null check(hasil in ('Kunjungan Toko','Tertarik / meminta penawaran','Menunggu keputusan','Belum merespons','Tidak berminat')),
 ringkasan text not null check(length(trim(ringkasan)) between 1 and 1000),
 bukti_jenis text not null check(bukti_jenis in ('file','link','none')),bukti_path text,bukti_nama text,
 langkah text,jadwal timestamptz,created_at timestamptz not null default now(),
 check((hasil='Tidak berminat' and langkah is null and jadwal is null) or (length(trim(langkah))>0 and jadwal>waktu_kontak)),
 check(bukti_jenis='none' or length(bukti_path)>0)
);
create index sla_sales_followups_period on public.sla_sales_followups(cabang,username,waktu_kontak);
create index sla_sales_followups_prospect on public.sla_sales_followups(id_prospek,waktu_kontak desc);
create index sla_sales_targets_employee on public.sla_sales_targets(username);
alter table public.sla_sales_targets enable row level security;
alter table public.sla_sales_followups enable row level security;
revoke all on public.sla_sales_targets,public.sla_sales_followups from public,anon,authenticated;
grant select on public.sla_sales_targets,public.sla_sales_followups to authenticated;
grant all on public.sla_sales_targets,public.sla_sales_followups to service_role;
create policy sales_target_read on public.sla_sales_targets for select to authenticated using(sla_sales_private.can_scope(cabang,username));
create policy sales_followup_read on public.sla_sales_followups for select to authenticated using(sla_sales_private.can_prospect(id_prospek,cabang));
create policy sales_target_server on public.sla_sales_targets for all to service_role using(true) with check(true);
create policy sales_followup_server on public.sla_sales_followups for all to service_role using(true) with check(true);

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('sla-sales-evidence','sla-sales-evidence',false,10485760,array['image/jpeg','image/png','image/webp','application/pdf']);
create policy sales_evidence_insert on storage.objects for insert to authenticated with check(
 bucket_id='sla-sales-evidence' and split_part(name,'/',3)=auth.uid()::text
 and sla_sales_private.can_prospect(split_part(name,'/',2),split_part(name,'/',1))
);
create policy sales_evidence_read on storage.objects for select to authenticated using(
 bucket_id='sla-sales-evidence' and sla_sales_private.can_prospect(split_part(name,'/',2),split_part(name,'/',1))
);

create function sla_sales_private.save_target(p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare u public.users%rowtype; target public.users%rowtype; r public.sla_sales_targets%rowtype;
 b text:=p_data->>'cabang'; m text:=p_data->>'periode'; person text:=p_data->>'username';
 amount numeric:=(p_data->>'omzet')::numeric; rate numeric:=(p_data->>'konversi')::numeric; qty numeric:=(p_data->>'followup_harian')::numeric;
begin
 if not sla_sales_private.can_scope(b,null,true) then raise exception 'Hanya manajemen cabang yang dapat mengatur target.'; end if;
 if m is null or m !~ '^\d{4}-(0[1-9]|1[0-2])$' or amount is null or amount<=0 or amount>999999999999999 or amount<>trunc(amount)
 or rate is null or rate<=0 or rate>100 or qty is null or qty<>trunc(qty) or qty not between 1 and 999
 or jsonb_typeof(p_data->'bukti_wajib') is distinct from 'boolean' then raise exception 'Periode atau nilai target tidak valid.'; end if;
 select * into u from public.users where auth_id=auth.uid();
 select * into target from public.users where username=person and lower(trim(role))='sales' and account_active;
 if not found or coalesce(nullif(target.hak_akses_cabang,''),target.cabang,'') not in ('Semua',b) then raise exception 'Sales tidak aktif atau berada di luar cabang.'; end if;
 insert into public.sla_sales_targets(cabang,periode,username,omzet,konversi,followup_harian,bukti_wajib,updated_by)
 values(b,m,person,amount,rate,qty::integer,(p_data->>'bukti_wajib')::boolean,u.auth_id)
 on conflict(cabang,periode,username) do update set omzet=excluded.omzet,konversi=excluded.konversi,followup_harian=excluded.followup_harian,
 bukti_wajib=excluded.bukti_wajib,updated_by=excluded.updated_by,updated_at=now() returning * into r;
 return to_jsonb(r);
end $$;

create function sla_sales_private.save_followup(p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare u public.users%rowtype;p public.prospek%rowtype;r public.sla_sales_followups%rowtype;
 rid uuid:=(p_data->>'id')::uuid;pid text:=p_data->>'id_prospek';b text:=p_data->>'cabang';contact timestamptz:=(p_data->>'waktu_kontak')::timestamptz;
 channel text:=p_data->>'kanal';result text:=p_data->>'hasil';note text:=trim(p_data->>'ringkasan');kind text:=p_data->>'bukti_jenis';
 path text:=nullif(p_data->>'bukti_path','');label text:=left(p_data->>'bukti_nama',250);next_action text:=nullif(p_data->>'langkah','');next_date timestamptz:=nullif(p_data->>'jadwal','')::timestamptz;
 required boolean:=true;history text;
begin
 if not sla_sales_private.can_prospect(pid,b) then raise exception 'Prospek berada di luar tanggung jawab atau hak akses Anda.'; end if;
 select * into u from public.users where auth_id=auth.uid();
 select * into r from public.sla_sales_followups where id=rid;
 if found then
  if r.author_auth_id<>u.auth_id or r.id_prospek<>pid or r.cabang<>b then raise exception 'Identitas catatan tidak cocok.'; end if;
  return to_jsonb(r);
 end if;
 select * into p from public.prospek where id_prospek=pid for update;
 if lower(trim(coalesce(p.status_prospek,''))) ~ 'closing|deal|batal|tanpa keterangan|menunggu pemulihan' then raise exception 'Prospek sudah selesai atau menunggu pemulihan. Muat ulang data.'; end if;
 if rid is null or contact is null or contact>now()+interval '5 minutes' or note is null or length(note) not between 1 and 1000
 or channel is null or channel not in ('WhatsApp','Telepon','Kunjungan','Email')
 or result is null or result not in ('Kunjungan Toko','Tertarik / meminta penawaran','Menunggu keputusan','Belum merespons','Tidak berminat')
 or kind is null or kind not in ('file','link','none') then raise exception 'Isi waktu, cara, hasil kontak, dan ringkasan dengan benar.'; end if;
 select t.bukti_wajib into required from public.sla_sales_targets t where t.cabang=b and t.username=u.username and t.periode=to_char(contact at time zone 'Asia/Makassar','YYYY-MM');
 required:=coalesce(required,true);
 if kind='none' and required then raise exception 'Bukti tindak lanjut wajib dilampirkan.'; end if;
 if kind='file' then
  if path is null or path not like b||'/'||pid||'/'||u.auth_id::text||'/'||rid::text||'.%'
  or not exists(select 1 from storage.objects where bucket_id='sla-sales-evidence' and name=path) then raise exception 'Bukti file belum diunggah atau bukan milik catatan ini.'; end if;
 elsif kind='link' then
  if path is null or length(path)>2000 or path !~ '^https?://[^[:space:]]+$' then raise exception 'Tautan bukti tidak valid.'; end if;
 else path:=null;label:=null;end if;
 if result='Tidak berminat' then next_action:=null;next_date:=null;
 elsif next_action is null or next_action not in ('Kirim penawaran','Hubungi kembali','Jadwalkan kunjungan','Konfirmasi pembayaran') or next_date is null or next_date<=contact then
  raise exception 'Isi langkah dan jadwal berikutnya setelah waktu kontak.';
 end if;
 insert into public.sla_sales_followups(id,id_prospek,cabang,username,author_auth_id,nama_sales,waktu_kontak,kanal,hasil,ringkasan,bukti_jenis,bukti_path,bukti_nama,langkah,jadwal)
 values(rid,pid,b,u.username,u.auth_id,u.nama_asli,contact,channel,result,note,kind,path,label,next_action,next_date) returning * into r;
 history:=format('[%s WITA] %s%sHasil: %s · %s%sRingkasan: %s%sBukti: %s%sJadwal: %s',
 to_char(contact at time zone 'Asia/Makassar','DD/MM/YYYY HH24:MI'),u.nama_asli,chr(10),result,channel,chr(10),note,chr(10),
 case when kind='none' then 'Tidak dilampirkan (opsional)' else 'Tersimpan pada catatan tindak lanjut '||rid::text end,chr(10),
 case when next_date is null then 'Tidak diperlukan' else next_action||' · '||to_char(next_date at time zone 'Asia/Makassar','DD/MM/YYYY HH24:MI')||' WITA' end);
 update public.prospek set waktu_follow_up_terakhir=greatest(waktu_follow_up_terakhir,contact),
 riwayat_follow_up=concat_ws(E'\n\n',nullif(trim(riwayat_follow_up),''),history) where id_prospek=pid;
 -- The original prospect evidence, ticket status, warranty and notification queues are untouched.
 return to_jsonb(r);
end $$;
revoke all on function sla_sales_private.save_target(jsonb),sla_sales_private.save_followup(jsonb) from public,anon;
grant execute on function sla_sales_private.save_target(jsonb),sla_sales_private.save_followup(jsonb) to authenticated;
create function public.sla_sales_save_target(p_data jsonb) returns jsonb language sql security invoker set search_path='' as $$select sla_sales_private.save_target(p_data)$$;
create function public.sla_sales_save_followup(p_data jsonb) returns jsonb language sql security invoker set search_path='' as $$select sla_sales_private.save_followup(p_data)$$;
revoke all on function public.sla_sales_save_target(jsonb),public.sla_sales_save_followup(jsonb) from public,anon;
grant execute on function public.sla_sales_save_target(jsonb),public.sla_sales_save_followup(jsonb) to authenticated;

-- Sales cannot manually close or reopen a lead. Existing verified-ticket sync remains valid.
create function sla_sales_private.guard_closing() returns trigger language plpgsql security invoker set search_path='' as $$
declare sales_role text; old_status text:='';new_status text:=lower(trim(coalesce(new.status_prospek,'')));
begin
 if auth.uid() is null then return new; end if;
 select lower(trim(role)) into sales_role from public.users where auth_id=auth.uid();
 if sales_role is distinct from 'sales' then return new; end if;
 if tg_op='UPDATE' then
  old_status:=lower(trim(coalesce(old.status_prospek,'')));
  if new_status=old_status then return new; end if;
  if old_status ~ 'closing|deal' then raise exception 'Closing mengikuti status tiket dan tidak dapat diubah manual oleh sales.'; end if;
 end if;
 if new_status !~ 'closing|deal' then return new; end if;
 if not sla_sales_private.can_prospect(new.id_prospek,coalesce(new.cabang,'Kendari')) or not exists(
  select 1 from public.tiket t where coalesce(t.cabang,'Kendari')=coalesce(new.cabang,'Kendari') and lower(trim(t.status)) in ('selesai','closed','closing')
  and t.waktu_lapor>=new.tanggal_input
  and regexp_replace(regexp_replace(regexp_replace(coalesce(t.no_wa_klien,''),'[^0-9]','','g'),'^0','62'),'^8','628')=regexp_replace(regexp_replace(regexp_replace(coalesce(new.no_wa,''),'[^0-9]','','g'),'^0','62'),'^8','628')
  and length(regexp_replace(coalesce(new.no_wa,''),'[^0-9]','','g'))>=8
  and ((nullif(trim(t.sales),'') is null and lower(regexp_replace(trim(t.klien_lokasi),'\s+',' ','g'))=lower(regexp_replace(trim(new.nama_calon_customer),'\s+',' ','g')))
   or array(select distinct lower(regexp_replace(trim(s),'\s+',' ','g')) from regexp_split_to_table(coalesce(t.sales,''),'\s*,\s*') s where trim(s)<>'' order by 1)
    =array(select distinct lower(regexp_replace(trim(s),'\s+',' ','g')) from regexp_split_to_table(coalesce(new.sales_penanggung_jawab,''),'\s*,\s*') s where trim(s)<>'' order by 1))
 ) then raise exception 'Closing hanya otomatis setelah tiket terkait berstatus selesai / closing.'; end if;
 return new;
end $$;
revoke all on function sla_sales_private.guard_closing() from public,anon;
grant execute on function sla_sales_private.guard_closing() to authenticated,service_role;
create trigger sla_sales_closing_from_ticket before insert or update of status_prospek on public.prospek for each row execute function sla_sales_private.guard_closing();
commit;
