-- No grade/achievement for outsourced, cancelled, warranty/free/gratis transactions.
-- Initial grading of completed work remains open before the next month's 7th, in WITA.
-- Existing paid bonus allocation, monthly approvals and salary ledgers are preserved.
set local lock_timeout='5s';
create or replace function public.sla_tiket_perlu_grade(p_ticket public.tiket)
returns boolean language sql immutable security invoker set search_path='' as $$
 select lower(btrim(coalesce(p_ticket.status,''))) not in ('cancel','batal','outsource')
 and lower(btrim(coalesce(p_ticket.no_transaksi,''))) not in ('garansi','free','gratis');
$$;
create or replace function public.sla_batas_pengisian_grade(p_completed timestamptz)
returns timestamptz language sql immutable security invoker set search_path='' as $$
 select (date_trunc('month',p_completed at time zone 'Asia/Makassar')+interval '1 month 6 days') at time zone 'Asia/Makassar';
$$;
create or replace function public.sla_achievement_ticket_eligible(p_ticket public.tiket)
returns boolean language sql immutable security invoker set search_path='' as $$
 select public.sla_tiket_perlu_grade(p_ticket)
 and nullif(btrim(to_jsonb(p_ticket)->>'garansi_asal'),'') is null
 and nullif(btrim(to_jsonb(p_ticket)->>'referensi_tiket_asal'),'') is null;
$$;
revoke all on function public.sla_tiket_perlu_grade(public.tiket),public.sla_batas_pengisian_grade(timestamptz) from public,anon;
grant execute on function public.sla_tiket_perlu_grade(public.tiket),public.sla_batas_pengisian_grade(timestamptz) to authenticated,service_role;

CREATE OR REPLACE FUNCTION public.sla_penilaian_tiket(p_auth_id uuid, p_id_tiket text, p_action text, p_revision integer DEFAULT 0, p_data jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare grade_deadline timestamptz; grade_closed boolean; request jsonb; u public.users%rowtype; t public.tiket%rowtype; a jsonb; prev jsonb; candidates jsonb; members jsonb;
  g text; pts integer; mode text; reason text; access text; managing boolean; own_ticket boolean; recipient boolean;
  m jsonb; c jsonb; share numeric; total numeric:=0; cnt integer; i integer:=0; units integer; duplicate_names text[]:='{}';
begin
  if coalesce(auth.role(),'')<>'service_role' then raise exception 'Akses server diperlukan.'; end if;
  if p_auth_id is null then raise exception 'Sesi tidak valid.'; end if;
  select * into u from public.users where auth_id=p_auth_id;
  if not found or (select count(*) from public.users where auth_id=p_auth_id)<>1 then raise exception 'Profil pengguna tidak unik.'; end if;
  if coalesce((to_jsonb(u)->>'account_active')::boolean,true) is not true then raise exception 'Akun nonaktif.'; end if;
  select * into t from public.tiket where id_tiket=p_id_tiket for update;
  if not found or p_id_tiket not like 'TKT-%' then raise exception 'Tiket tidak ditemukan.'; end if;
  access:=lower(coalesce(nullif(btrim(u.hak_akses_cabang),''),u.cabang,''));
  if access not in ('kendari','raha','semua') or (access<>'semua' and access<>lower(coalesce(t.cabang,'Kendari'))) then raise exception 'Cabang tiket di luar hak akses.'; end if;
  managing:=lower(u.role) in ('admin','admin_raha','manager','direktur');
  candidates:=public.sla_penilaian_kandidat(t);
  own_ticket:=lower(btrim(u.nama_asli))=any(public.sla_penilaian_nama(coalesce(t.teknisi,'')||','||coalesce(t.teknisi_sebelumnya,'')))
    or exists(select 1 from jsonb_array_elements(candidates) e where lower(btrim(e->>'name'))=lower(btrim(u.nama_asli)))
    or exists(select 1 from jsonb_array_elements(coalesce(t.penilaian_teknisi->'allocation'->'members','[]')) e where lower(btrim(e->>'name'))=lower(btrim(u.nama_asli)));
  if not managing and not (lower(u.role) in ('teknisi','freelance') and own_ticket) then raise exception 'Akses penilaian tiket ditolak.'; end if;
  a:=t.penilaian_teknisi; prev:=a;
  grade_deadline:=public.sla_batas_pengisian_grade(t.waktu_selesai);
  grade_closed:=t.status='Selesai' and a->'achievement' is null
    and a->'grade'->>'status' is distinct from 'approved'
    and (grade_deadline is null or public.sla_gaji_sekarang()>=grade_deadline);
  if p_action='read' then
    if a is not null and a->'achievement' is null and a->'bonusSnapshot' is null and coalesce(a->'allocation'->>'status','default')='default' then
      a:=jsonb_set(a,'{allocation}',public.sla_penilaian_bagi_rata(t));
    end if;
    return jsonb_build_object('status','sukses','assessment',a,'candidates',candidates,'ticketStatus',t.status,'paid',t.status_pembayaran='Lunas','gradeDeadline',grade_deadline,'gradeClosed',grade_closed,'gradeRequired',public.sla_tiket_perlu_grade(t));
  end if;
  if p_action in ('proposeGrade','approveGrade','rejectGrade','postAchievement') and not public.sla_tiket_perlu_grade(t) then
    raise exception 'Tiket Outsource, Cancel/Batal, atau transaksi Garansi/Free/Gratis tidak perlu grade dan tidak mendapat poin pencapaian.';
  end if;
  if p_action in ('proposeGrade','approveGrade','rejectGrade') and grade_closed then
    raise exception 'Masa pengisian grade awal berakhir sebelum tanggal 7 bulan berikutnya (00.00 WITA).';
  end if;
  if t.status in ('Cancel','Batal') then raise exception 'Tiket batal tidak dapat dinilai.'; end if;
  if coalesce((a->>'revision')::integer,0)<>p_revision then raise exception 'Penilaian sudah berubah. Muat ulang sebelum menyimpan.'; end if;
  if a is null then
    if p_action not in ('proposeGrade','proposeAllocation') then raise exception 'Ajukan grade atau pembagian terlebih dahulu.'; end if;
    if t.status_pembayaran='Lunas' and not (p_action='proposeGrade' and t.status='Selesai' and not grade_closed) then raise exception 'Pembagian tiket yang sudah cair tetap dikunci.'; end if;
    if p_action<>'proposeGrade' and t.status='Selesai' and (t.waktu_selesai at time zone 'Asia/Makassar')::date < (date_trunc('month',now() at time zone 'Asia/Makassar'))::date then raise exception 'Riwayat bulan lalu tidak diubah melalui penilaian baru.'; end if;
    a:=jsonb_build_object('version',1,'revision',0,'startedAt',now(),'allocation',public.sla_penilaian_bagi_rata(t));
    if t.status_pembayaran='Lunas' then
      -- Capture the legacy equal split; adding a grade must not change paid bonus shares.
      a:=jsonb_set(a,'{allocation}',public.sla_penilaian_bagi_rata(t,true));
      a:=jsonb_set(a,'{bonusSnapshot}',jsonb_build_object('members',a->'allocation'->'members','frozenAt',coalesce(t.tanggal_lunas,public.sla_gaji_sekarang()),'legacy',true));
    end if;
  end if;
  if a->'achievement' is not null then
    if p_action='postAchievement' then return jsonb_build_object('status','sukses','assessment',a,'candidates',candidates); end if;
    if p_action not in ('proposeGrade','approveGrade','rejectGrade') then raise exception 'Pencapaian telah disahkan. Gunakan revisi grade; pembagian pelaksana tetap dikunci.'; end if;
  end if;
  reason:=btrim(coalesce(p_data->>'reason',''));
  if length(reason)>2000 then raise exception 'Alasan maksimal 2000 karakter.'; end if;
  if a->'bonusSnapshot' is null and coalesce(a->'allocation'->>'status','default')='default' then
    a:=jsonb_set(a,'{allocation}',public.sla_penilaian_bagi_rata(t));
  end if;
  if p_action='proposeGrade' then
    g:=p_data->>'grade'; pts:=case g when 'S' then 16 when 'A' then 8 when 'B' then 4 when 'C' then 2 when 'D' then 1 else null end;
    if pts is null or length(reason)<5 then raise exception 'Pilih grade dan jelaskan diagnosis/lingkup pekerjaan.'; end if;
    if managing and own_ticket then raise exception 'Admin yang juga pelaksana tiket memerlukan penetapan grade oleh admin lain.'; end if;
    -- The server decides from the saved role: staff propose; managers set directly.
    a:=jsonb_set(a,'{grade}',jsonb_build_object('value',g,'points',pts,'reason',reason,
      'status',case when managing then 'approved' else 'pending' end,
      'decisionMode',case when managing then 'direct' else 'proposal' end,
      'proposedBy',p_auth_id,'proposedName',u.nama_asli,'proposedAt',now(),'scope',t.jenis_pekerjaan));
    if managing then
      a:=jsonb_set(a,'{grade}',(a->'grade')||jsonb_build_object('reviewedBy',p_auth_id,'reviewedName',u.nama_asli,'reviewedAt',now(),'reviewNote','Ditetapkan langsung oleh pengelola cabang.'));
    end if;
    if managing then
      a:=a-'achievement';
      if a->'gradeRequest' is not null then
        a:=jsonb_set(a,'{gradeRequest}',(a->'gradeRequest')||jsonb_build_object('status','superseded','reviewedBy',p_auth_id,'reviewedName',u.nama_asli,'reviewedAt',now(),'reviewNote',reason));
      end if;
    elsif prev->'grade'->>'status'='approved' then
      -- A proposal never replaces the currently approved grade or posted points.
      a:=jsonb_set(a,'{gradeRequest}',a->'grade');
      a:=jsonb_set(a,'{grade}',prev->'grade');
    end if;
  elsif p_action in ('approveGrade','rejectGrade') then
    request:=case when a->'gradeRequest'->>'status'='pending' then a->'gradeRequest' else a->'grade' end;
    g:=request->>'value';
    if request->>'status' is distinct from 'pending' or g is null then raise exception 'Tidak ada pengajuan grade yang menunggu keputusan.'; end if;
    if not managing or own_ticket then raise exception 'Keputusan grade memerlukan pengelola cabang yang bukan pelaksana/penerima.'; end if;
    if p_action='rejectGrade' and length(reason)<5 then raise exception 'Isi alasan penolakan.'; end if;
    request:=request||jsonb_build_object('status',case when p_action='approveGrade' then 'approved' else 'rejected' end,'reviewedBy',p_auth_id,'reviewedName',u.nama_asli,'reviewedAt',now(),'reviewNote',reason,'decisionMode','review');
    if a->'gradeRequest'->>'status'='pending' then
      a:=jsonb_set(a,'{gradeRequest}',request);
      if p_action='approveGrade' then a:=jsonb_set(a-'achievement','{grade}',request); end if;
    else
      a:=jsonb_set(a,'{grade}',request);
      if p_action='approveGrade' then a:=a-'achievement'; end if;
    end if;
  elsif p_action in ('proposeAllocation','approveAllocation','rejectAllocation') then
    if a->'bonusSnapshot' is not null then raise exception 'Pembagian bonus telah dikunci saat pencairan.'; end if;
    if p_action='rejectAllocation' then
      if not managing or own_ticket then raise exception 'Penetapan kontribusi memerlukan admin cabang yang bukan pelaksana/penerima.'; end if;
      if a->'allocation'->>'status'<>'pending' or length(reason)<5 then raise exception 'Isi alasan penolakan usulan yang menunggu.'; end if;
      a:=jsonb_set(a,'{allocation}',(a->'allocation')||jsonb_build_object('status','rejected','reviewNote',reason,'reviewedBy',p_auth_id,'reviewedName',u.nama_asli,'reviewedAt',now()));
    else
      mode:=case when p_action='approveAllocation' then a->'allocation'->>'mode' else p_data->>'mode' end;
      if mode not in ('equal','custom') or mode is null then raise exception 'Mode pembagian tidak valid.'; end if;
      members:=case when p_action='approveAllocation' and mode='custom' then a->'allocation'->'members' else coalesce(p_data->'members',a->'allocation'->'members') end;
      if jsonb_typeof(members) is distinct from 'array' or jsonb_array_length(members) not between 1 and 32 then raise exception 'Konfirmasi 1 sampai 32 pelaksana.'; end if;
      cnt:=jsonb_array_length(members); i:=0; total:=0; duplicate_names:='{}'; members:=coalesce(members,'[]');
      for m in select e from jsonb_array_elements(members) e loop
        select e into c from jsonb_array_elements(candidates) e where e->>'username'=m->>'username' or
          (m->>'username' is null and lower(btrim(e->>'name'))=lower(btrim(m->>'name')));
        if c is null or lower(btrim(c->>'name'))=any(duplicate_names) then raise exception 'Pelaksana harus berasal dari penugasan/riwayat tiket dan tidak boleh ganda.'; end if;
        duplicate_names:=array_append(duplicate_names,lower(btrim(c->>'name')));
        share:=case when mode='equal' then (1000000/cnt + case when i<1000000%cnt then 1 else 0 end)/10000.0 else (m->>'share')::numeric end;
        if share is null or share<0 or share>100 or share<>round(share,4) then raise exception 'Persentase 0–100, maksimal 4 angka desimal.'; end if;
        total:=total+share;
        members:=jsonb_set(members,array[i::text],jsonb_build_object('username',c->>'username','name',c->>'name','share',share)); i:=i+1;
      end loop;
      if total<>100 then raise exception 'Total persentase kontribusi harus tepat 100%%.'; end if;
      recipient:=exists(select 1 from jsonb_array_elements(members) e where lower(btrim(e->>'name'))=lower(btrim(u.nama_asli)) and (e->>'share')::numeric>0);
      if p_action='proposeAllocation' then
        if mode='custom' and (length(reason)<5 or coalesce((p_data->>'teamConfirmed')::boolean,false) is not true) then raise exception 'Isi alasan dan konfirmasi pembahasan tim untuk persentase khusus.'; end if;
        if managing and (recipient or own_ticket) then raise exception 'Admin yang juga penerima poin memerlukan penetapan kontribusi oleh admin lain.'; end if;
        a:=jsonb_set(a,'{allocation}',jsonb_build_object('mode',mode,'status',case when managing then 'approved' else 'pending' end,'members',members,'reason',reason,'proposedBy',p_auth_id,'proposedName',u.nama_asli,'proposedAt',now(),'teamConfirmed',mode='equal' or (p_data->>'teamConfirmed')::boolean));
        if managing then
          a:=jsonb_set(a,'{allocation}',(a->'allocation')||jsonb_build_object('approvedBy',p_auth_id,'approvedName',u.nama_asli,'approvedAt',now(),'assignment',array_to_string(public.sla_penilaian_nama(t.teknisi),','),'decisionMode','direct'));
        end if;
      else
        if not managing or recipient or own_ticket then raise exception 'Penetapan kontribusi memerlukan admin cabang yang bukan pelaksana/penerima.'; end if;
        if a->'allocation'->>'status' not in ('default','pending') then raise exception 'Ajukan ulang pembagian sebelum disahkan.'; end if;
        a:=jsonb_set(a,'{allocation}',(a->'allocation')||jsonb_build_object('members',members,'status','approved','automatic',false,'approvedBy',p_auth_id,'approvedName',u.nama_asli,'approvedAt',now(),'assignment',array_to_string(public.sla_penilaian_nama(t.teknisi),',')));
      end if;
    end if;
  elsif p_action='postAchievement' then
    -- Compatibility for an already-open old page: use the same automatic rules.
    t.penilaian_teknisi:=a;
    a:=public.sla_hasil_pencapaian_otomatis(t);
    if a->'achievement' is null then raise exception 'Pencapaian otomatis menunggu pekerjaan selesai, BA/PIC/tanda tangan lengkap, grade dan pembagian sah.'; end if;
  else raise exception 'Tindakan penilaian tidak dikenal.';
  end if;
  if prev->'achievement' is not null and a->'achievement' is null then
    if a->'grade'->>'scope' is distinct from t.jenis_pekerjaan then raise exception 'Lingkup berubah. Revisi grade sesuai pekerjaan saat ini.'; end if;
    t.penilaian_teknisi:=a;
    a:=public.sla_hasil_pencapaian_otomatis(t);
    if a->'achievement' is null then raise exception 'Revisi pencapaian memerlukan pekerjaan selesai, BA/PIC/tanda tangan lengkap dan pembagian sah.'; end if;
  end if;
  a:=jsonb_set(a,'{revision}',to_jsonb(p_revision+1));
  update public.tiket set penilaian_teknisi=a where id_tiket=p_id_tiket returning penilaian_teknisi into a;
  insert into public.sla_penilaian_tiket_audit(id_tiket,cabang,actor_auth_id,actor_username,tindakan,sebelum,sesudah)
    values(p_id_tiket,coalesce(t.cabang,'Kendari'),p_auth_id,u.username,case when p_action='proposeGrade' and managing and prev->'achievement' is not null then 'reviseGrade' when p_action='proposeGrade' and managing then 'setGrade' when p_action='proposeAllocation' and managing then 'setAllocation' else p_action end,prev,a);
  return jsonb_build_object('status','sukses','assessment',a,'candidates',candidates);
end;
$function$;

CREATE OR REPLACE FUNCTION public.sla_performa_sumber_teknisi(p_username text, p_periode text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare u public.users%rowtype; result jsonb; branch text; begin
 if coalesce(auth.role(),'')<>'service_role' then raise exception 'Akses server diperlukan.'; end if;
 if p_periode !~ '^\d{4}-(0[1-9]|1[0-2])$' or p_periode<'2026-10' or p_periode>to_char(public.sla_gaji_sekarang() at time zone 'Asia/Makassar','YYYY-MM') then raise exception 'Periode belum tersedia.'; end if;
 select * into strict u from public.users where username=p_username;
 if u.account_active is not true or coalesce(u.gaji_pokok,0)<=0 then raise exception 'Rekap hanya untuk pegawai aktif dengan gaji pokok.'; end if;
 branch:=public.sla_gaji_cabang(u);
 with related as (
  select t.* from public.tiket t where coalesce(t.cabang,'Kendari')=branch and (
   lower(regexp_replace(btrim(u.nama_asli),'\s+',' ','g'))=any(public.sla_penilaian_nama(coalesce(t.teknisi,'')||','||coalesce(t.teknisi_sebelumnya,'')))
   or exists(select 1 from jsonb_array_elements(coalesce(t.riwayat_penggantian_teknisi,'[]')) h where lower(btrim(u.nama_asli))=any(public.sla_penilaian_nama(coalesce(h->>'dari','')||','||coalesce(h->>'ke',''))))
   or exists(select 1 from jsonb_array_elements(coalesce(t.penilaian_teknisi->'achievement'->'members','[]')) m where m->>'username'=u.username or lower(btrim(m->>'name'))=lower(btrim(u.nama_asli)))
  )
 ), selected as (
  select * from related r where
   p_periode=any(array[to_char(r.waktu_lapor at time zone 'Asia/Makassar','YYYY-MM'),to_char(r.waktu_penugasan at time zone 'Asia/Makassar','YYYY-MM'),to_char(r.waktu_selesai at time zone 'Asia/Makassar','YYYY-MM'),to_char(r.tenggat_waktu at time zone 'Asia/Makassar','YYYY-MM'),to_char(r.tenggat_respon at time zone 'Asia/Makassar','YYYY-MM')])
   or exists(select 1 from jsonb_array_elements(coalesce(r.riwayat_penggantian_teknisi,'[]')) h where to_char(nullif(h->>'waktu','')::timestamptz at time zone 'Asia/Makassar','YYYY-MM')=p_periode)
   or exists(select 1 from public.garansi g where g.referensi_tiket_nota=r.id_tiket and g.cabang=branch and g.tanggal_mulai<((p_periode||'-01')::date+interval '1 month') at time zone 'Asia/Makassar' and g.tanggal_habis>=((p_periode||'-01')::date) at time zone 'Asia/Makassar')
   or exists(select 1 from public.tiket c where c.referensi_tiket_asal=r.id_tiket and c.cabang=branch and to_char(c.waktu_lapor at time zone 'Asia/Makassar','YYYY-MM')=p_periode)
  union select t.* from public.tiket t where t.cabang=branch and to_char(t.waktu_lapor at time zone 'Asia/Makassar','YYYY-MM')=p_periode and exists(select 1 from related r where t.referensi_tiket_asal=r.id_tiket or t.garansi_asal in(select g.id_garansi from public.garansi g where g.referensi_tiket_nota=r.id_tiket and g.cabang=branch))
 ) select jsonb_build_object('period',p_periode,'profile',jsonb_build_object('username',u.username,'name',u.nama_asli,'branch',branch),
  'duplicateName',(select count(*)<>1 from public.users x where x.account_active is true and lower(btrim(x.nama_asli))=lower(btrim(u.nama_asli)) and public.sla_gaji_cabang(x)=branch),
  'tickets',coalesce((select jsonb_agg(jsonb_build_object(
   'id_tiket',t.id_tiket,'no_transaksi',t.no_transaksi,'teknisi',t.teknisi,'teknisi_sebelumnya',t.teknisi_sebelumnya,'status',t.status,
   'waktu_selesai',t.waktu_selesai,'waktu_lapor',t.waktu_lapor,'waktu_penugasan',t.waktu_penugasan,
   'tenggat_waktu',t.tenggat_waktu,'tenggat_respon',t.tenggat_respon,'waktu_respon',t.waktu_respon,
   'penilaian_teknisi',t.penilaian_teknisi-'bonusSnapshot'-'gradeRequest'-'revision','konteks_pekerjaan',t.konteks_pekerjaan,'riwayat_penggantian_teknisi',t.riwayat_penggantian_teknisi,
   'penalti_teknisi_lama',t.penalti_teknisi_lama,'keterangan',t.keterangan,
   'garansi_asal',t.garansi_asal,'referensi_tiket_asal',t.referensi_tiket_asal) order by t.id_tiket) from selected t),'[]'),
  'warranties',coalesce((select jsonb_agg(jsonb_build_object('id_garansi',g.id_garansi,'referensi_tiket_nota',g.referensi_tiket_nota,
    'tanggal_mulai',g.tanggal_mulai,'tanggal_habis',g.tanggal_habis,'item_garansi',g.item_garansi,'riwayat_klaim_item',g.riwayat_klaim_item) order by g.id_garansi)
    from public.garansi g where g.cabang=branch and g.referensi_tiket_nota in(select id_tiket from selected) and
    (g.tanggal_mulai<((p_periode||'-01')::date+interval '1 month') at time zone 'Asia/Makassar' and g.tanggal_habis>=((p_periode||'-01')::date) at time zone 'Asia/Makassar'
     or exists(select 1 from public.tiket c where c.cabang=branch and (c.garansi_asal=g.id_garansi or c.referensi_tiket_asal=g.referensi_tiket_nota) and to_char(c.waktu_lapor at time zone 'Asia/Makassar','YYYY-MM')=p_periode))),'[]'),
  'unknownWarrantyClaims',(select count(*) from public.tiket t where t.cabang=branch and nullif(t.garansi_asal,'') is not null and nullif(t.referensi_tiket_asal,'') is null and to_char(t.waktu_lapor at time zone 'Asia/Makassar','YYYY-MM')=p_periode)
  ,'episodes',coalesce((select jsonb_agg(to_jsonb(e) order by e.id) from public.sla_performa_episode e where e.cabang=branch and lower(regexp_replace(btrim(u.nama_asli),'\s+',' ','g'))=any(public.sla_penilaian_nama(e.teknisi)) and p_periode=any(array[to_char(e.waktu_pergantian at time zone 'Asia/Makassar','YYYY-MM'),to_char(e.tenggat_waktu at time zone 'Asia/Makassar','YYYY-MM'),to_char(e.tenggat_respon at time zone 'Asia/Makassar','YYYY-MM')])),'[]')
 ) into result;
 return jsonb_build_object('data',result,'hash',md5(result::text));
end $function$;

CREATE OR REPLACE FUNCTION public.sla_performa_sumber(p_username text, p_periode text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare u public.users%rowtype; result jsonb; v_branch text; v_start timestamptz; v_end timestamptz;
begin
 if coalesce(auth.role(),'')<>'service_role' then raise exception 'Akses server diperlukan.'; end if;
 select * into strict u from public.users where username=p_username;
 if u.account_active is not true or coalesce(u.gaji_pokok,0)<=0 then raise exception 'Rekap hanya untuk pegawai aktif dengan gaji pokok.'; end if;
 if lower(u.role)<>'sales' then return public.sla_performa_sumber_teknisi(p_username,p_periode); end if;
 if p_periode !~ '^\d{4}-(0[1-9]|1[0-2])$' or p_periode<'2026-10' or p_periode>to_char(public.sla_gaji_sekarang() at time zone 'Asia/Makassar','YYYY-MM') then raise exception 'Periode belum tersedia.'; end if;
 v_branch:=public.sla_gaji_cabang(u);
 v_start:=((p_periode||'-01')::date)::timestamp at time zone 'Asia/Makassar';
 v_end:=((p_periode||'-01')::date+interval '1 month') at time zone 'Asia/Makassar';
 with warranty_rows as (
  select g.id_garansi,g.referensi_tiket_nota,g.no_transaksi,g.tanggal_mulai,g.sales,g.omzet from public.garansi g left join public.tiket t on t.id_tiket=g.referensi_tiket_nota and coalesce(t.cabang,'Kendari')=v_branch
  where coalesce(g.cabang,'Kendari')=v_branch and coalesce(g.tanggal_mulai,t.tanggal_lunas,t.waktu_selesai,t.waktu_lapor)>=v_start
   and coalesce(g.tanggal_mulai,t.tanggal_lunas,t.waktu_selesai,t.waktu_lapor)<v_end
 ), sale_rows as (
  select s.* from public.penjualan s where coalesce(s.cabang,'Kendari')=v_branch and (
   s.waktu_lapor>=v_start and s.waktu_lapor<v_end
   or exists(select 1 from warranty_rows g where upper(btrim(g.referensi_tiket_nota)) in (upper(btrim(s.id_penjualan)),upper(btrim(s.no_transaksi)))))
 ), followups as (
  select f.* from public.sla_sales_followups f where f.cabang=v_branch and f.username=u.username and f.waktu_kontak>=v_start and f.waktu_kontak<v_end
 ), prospects as (
  select p.id_prospek,p.tanggal_input,p.status_prospek,p.sales_penanggung_jawab,p.no_wa from public.prospek p where coalesce(p.cabang,'Kendari')=v_branch
   and lower(regexp_replace(btrim(u.nama_asli),'\s+',' ','g'))=any(public.sla_penilaian_nama(p.sales_penanggung_jawab))
   and (p.tanggal_input>=v_start and p.tanggal_input<v_end or p.id_prospek in(select f.id_prospek from followups f))
 )
 select jsonb_build_object('period',p_periode,'profile',jsonb_build_object('username',u.username,'name',u.nama_asli,'branch',v_branch,'role','sales'),
  'duplicateName',(select count(*)<>1 from public.users x where x.account_active is true and lower(btrim(x.nama_asli))=lower(btrim(u.nama_asli)) and public.sla_gaji_cabang(x)=v_branch),
  'salesTarget',(select jsonb_build_object('omzet',t.omzet,'konversi',t.konversi,'followup_harian',t.followup_harian,'bukti_wajib',t.bukti_wajib)
   from public.sla_sales_targets t where t.username=u.username and t.cabang=v_branch and t.periode=p_periode),
  'sales',coalesce((select jsonb_agg(jsonb_build_object('id_penjualan',s.id_penjualan,'no_transaksi',s.no_transaksi,
   'waktu_lapor',case when s.waktu_lapor>=v_start and s.waktu_lapor<v_end then s.waktu_lapor end,
   'nominal_rp',case when s.waktu_lapor>=v_start and s.waktu_lapor<v_end then s.nominal_rp end,
   'sales',case when s.waktu_lapor>=v_start and s.waktu_lapor<v_end then s.sales end) order by s.id_penjualan) from sale_rows s),'[]'),
  'salesWarranties',coalesce((select jsonb_agg(jsonb_build_object('id_garansi',g.id_garansi,'referensi_tiket_nota',g.referensi_tiket_nota,
   'no_transaksi',g.no_transaksi,'tanggal_mulai',g.tanggal_mulai,'sales',g.sales,'omzet',g.omzet) order by g.id_garansi) from warranty_rows g),'[]'),
  'salesTickets',coalesce((select jsonb_agg(jsonb_build_object('id_tiket',t.id_tiket,'no_transaksi',t.no_transaksi,'status',t.status,'sales',t.sales,
   'tanggal_lunas',t.tanggal_lunas,'waktu_selesai',t.waktu_selesai,'waktu_lapor',t.waktu_lapor) order by t.id_tiket) from public.tiket t
   where coalesce(t.cabang,'Kendari')=v_branch and t.id_tiket in(select g.referensi_tiket_nota from warranty_rows g)),'[]'),
  'salesProspects',coalesce((select jsonb_agg(jsonb_build_object('id_prospek',p.id_prospek,'tanggal_input',p.tanggal_input,
   'status_prospek',case when p.tanggal_input>=v_start and p.tanggal_input<v_end then p.status_prospek end,
   'sales_penanggung_jawab',p.sales_penanggung_jawab,'no_wa',p.no_wa) order by p.id_prospek) from prospects p),'[]'),
  'salesFollowups',coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'id_prospek',f.id_prospek,'username',f.username,'waktu_kontak',f.waktu_kontak,
   'bukti_jenis',f.bukti_jenis,'bukti_path',f.bukti_path) order by f.id) from followups f),'[]'),
  'salesHolidays',coalesce((select jsonb_agg(jsonb_build_object('tanggal_libur_tambahan',p.tanggal_libur_tambahan)) from public.payroll_bulanan p
   where p.periode=p_periode and coalesce(p.cabang,'Kendari')=v_branch and lower(btrim(p.nama_pegawai))=lower(btrim(u.nama_asli))),'[]'),
  'salesLeaves',coalesce((select jsonb_agg(jsonb_build_object('status',p.status,'tanggal_mulai',p.tanggal_mulai,'tanggal_selesai',p.tanggal_selesai,
   'kembali_bekerja_pada',least(p.kembali_bekerja_pada,(select min(a.waktu_absen) from public.absensi a
    where lower(btrim(a.nama_pegawai))=lower(btrim(u.nama_asli)) and coalesce(a.cabang,'Kendari')=v_branch
    and a.waktu_absen>=p.tanggal_mulai::timestamp at time zone 'Asia/Makassar' and a.tipe_absen in ('Masuk','Masuk Setelah Istirahat')
    and coalesce(a.status_disiplin,'') !~* 'Lupa Absen Masuk|Koreksi|Auto'))) order by p.id_pengajuan) from public.pengajuan_cuti p
   where p.status='Disetujui' and p.jenis in ('Sakit','Izin') and coalesce(p.cabang,'Kendari')=v_branch
   and lower(btrim(p.nama_pegawai))=lower(btrim(u.nama_asli)) and p.tanggal_mulai<((p_periode||'-01')::date+interval '1 month')
   and (p.tanggal_selesai is null or p.tanggal_selesai>=(p_periode||'-01')::date)),'[]')
 ) into result;
 return jsonb_build_object('data',result,'hash',md5(result::text));
end $function$;

notify pgrst,'reload schema';
