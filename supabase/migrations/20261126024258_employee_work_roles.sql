begin;
set local lock_timeout = '3s';

-- Opt-in for employees whose primary role is Sales. The primary profile is
-- also the identity used for attendance and payroll.
create table sla_account_private.work_role_enrollments (
  auth_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default true
);
create table sla_account_private.work_role_sessions (
  session_id uuid primary key references auth.sessions(id) on delete cascade,
  auth_id uuid not null references sla_account_private.work_role_enrollments(auth_id) on delete cascade,
  work_role text not null check (work_role in ('sales', 'teknisi')),
  selected_at timestamptz not null default now()
);
create index work_role_sessions_actor on sla_account_private.work_role_sessions(auth_id);
revoke all on sla_account_private.work_role_enrollments, sla_account_private.work_role_sessions
  from public, anon, authenticated, service_role;

-- Empty string means a single-role account. NULL means an enrolled account
-- without a valid selection. Callers must distinguish these states.
create function sla_account_private.work_role(p_actor uuid, p_session uuid)
returns text language sql stable security definer set search_path = '' as $$
  select case when g.auth_id is null then '' else (
    select w.work_role
    from sla_account_private.work_role_sessions w
    join auth.sessions s on s.id = w.session_id and s.user_id = w.auth_id
    join public.users u on u.auth_id = w.auth_id
    where w.session_id = p_session and w.auth_id = g.auth_id
      and lower(btrim(u.role)) = 'sales' and u.account_active and not u.account_sync_pending
      and (s.not_after is null or s.not_after > now())
      and (u.account_session_after is null or s.created_at > u.account_session_after)
  ) end
  from (select p_actor as auth_id) actor
  left join sla_account_private.work_role_enrollments g on g.auth_id = actor.auth_id and g.enabled
$$;

create function sla_account_private.current_work_role()
returns text language sql stable security definer set search_path = '' as $$
  select sla_account_private.work_role(
    auth.uid(), case when auth.jwt()->>'session_id' ~*
      '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then (auth.jwt()->>'session_id')::uuid end
  )
$$;

create function public.sla_work_role_context(p_role text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := auth.uid();
  v_session uuid;
  v_primary text;
  v_enrolled boolean;
  v_active text;
begin
  if not sla_account_private.allowed() then
    raise sqlstate 'PT401' using message = 'Akun atau sesi sudah tidak aktif. Silakan login kembali.';
  end if;
  v_session := (auth.jwt()->>'session_id')::uuid;
  select lower(btrim(u.role)) into strict v_primary from public.users u where u.auth_id = v_actor;
  perform 1 from sla_account_private.work_role_enrollments g where g.auth_id = v_actor and g.enabled for share;
  v_enrolled := found;
  if v_enrolled and v_primary is distinct from 'sales' then
    raise sqlstate 'PT403' using message = 'Peran kerja akun perlu ditinjau oleh admin.';
  end if;

  if p_role is not null then
    if not v_enrolled or p_role not in ('sales', 'teknisi') then
      raise sqlstate 'PT403' using message = 'Peran ini tidak tersedia untuk akun Anda.';
    end if;
    insert into sla_account_private.work_role_sessions(session_id, auth_id, work_role)
    values (v_session, v_actor, p_role) on conflict (session_id) do nothing;
  end if;
  v_active := sla_account_private.work_role(v_actor, v_session);
  if p_role is not null and v_active is distinct from p_role then
    raise sqlstate 'PT409' using message = 'Peran sesi ini sudah dipilih. Keluar dan login kembali untuk berganti peran.';
  end if;

  return jsonb_build_object(
    'dual', v_enrolled, 'role', case when v_enrolled then v_active else v_primary end,
    'sessionId', v_session
  );
end $$;

create function public.sla_set_work_roles(p_username text, p_enabled boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_admin public.users%rowtype;
  v_target public.users%rowtype;
  v_admin_branch text;
  v_target_branch text;
begin
  if not sla_account_private.allowed() then
    raise sqlstate 'PT401' using message = 'Sesi admin sudah tidak aktif.';
  end if;
  select * into strict v_admin from public.users where auth_id = auth.uid();
  if coalesce(lower(btrim(v_admin.role)), '') not in ('admin', 'admin_raha') or p_enabled is null then
    raise sqlstate 'PT403' using message = 'Hanya admin yang dapat mengatur peran kerja.';
  end if;
  select * into strict v_target from public.users where username = p_username for update;
  v_admin_branch := lower(btrim(coalesce(nullif(v_admin.hak_akses_cabang, ''), v_admin.cabang, '')));
  v_target_branch := lower(btrim(coalesce(nullif(v_target.hak_akses_cabang, ''), v_target.cabang, '')));
  if v_target.auth_id is null or v_target.auth_id = v_admin.auth_id
    or v_target_branch not in ('kendari', 'raha', 'semua')
    or (v_admin_branch <> 'semua' and v_admin_branch <> v_target_branch)
    or (lower(btrim(v_admin.role)) = 'admin_raha' and (v_admin_branch <> 'raha' or v_target_branch <> 'raha')) then
    raise sqlstate 'PT403' using message = 'Profil berada di luar hak akses admin.';
  end if;
  if p_enabled then
    if v_target.role is null or lower(btrim(v_target.role)) <> 'sales'
      or not v_target.account_active or v_target.account_sync_pending then
      raise sqlstate 'PT403' using message = 'Peran Teknisi tambahan hanya tersedia untuk akun Sales yang aktif.';
    end if;
    insert into sla_account_private.work_role_enrollments as g(auth_id)
    values (v_target.auth_id)
    on conflict (auth_id) do update set enabled = true where not g.enabled;
  else
    update sla_account_private.work_role_enrollments set enabled = false where auth_id = v_target.auth_id and enabled;
  end if;
  if found then
    delete from sla_account_private.work_role_sessions where auth_id = v_target.auth_id;
    update public.users set account_session_after = clock_timestamp() where username = v_target.username;
  end if;
  return p_enabled;
end $$;

create function public.sla_work_role_roster()
returns table (username text) language sql stable security definer set search_path = '' as $$
  select u.username::text from public.users u
  join sla_account_private.work_role_enrollments g on g.auth_id = u.auth_id and g.enabled
  where sla_account_private.allowed() and sla_account_private.current_work_role() is not null
    and lower(btrim(u.role)) = 'sales' and u.account_active and not u.account_sync_pending
$$;

create or replace function public.sla_assert_account_session()
returns boolean language plpgsql stable security invoker set search_path = pg_catalog as $$
begin
  if not sla_account_private.allowed() then
    raise sqlstate 'PT401' using message = 'Akun nonaktif atau sesi sudah dicabut. Silakan hubungi admin atau login kembali.';
  end if;
  if sla_account_private.current_work_role() is null then
    raise sqlstate 'PT403' using message = 'Pilih peran kerja sebelum membuka workspace.';
  end if;
  return true;
end $$;

create or replace function public.sla_account_pre_request()
returns void language plpgsql stable security invoker set search_path = pg_catalog as $$
begin
  if current_user = 'authenticated' and ltrim(current_setting('request.path', true), '/') is distinct from 'rpc/sla_work_role_context' then
    perform public.sla_assert_account_session();
  end if;
end $$;

-- Apply the session gate to Realtime and Storage as well as direct table reads.
do $$
declare t record;
begin
  for t in
    select n.nspname, c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p') and c.relrowsecurity
      and (n.nspname = 'public' or (n.nspname = 'storage' and c.relname = 'objects'))
  loop
    execute format('create policy sla_work_role_selected on %I.%I as restrictive for all to authenticated using ((select sla_account_private.current_work_role()) is not null) with check ((select sla_account_private.current_work_role()) is not null)', t.nspname, t.relname);
  end loop;
end $$;

create function sla_account_private.work_role_branch(p_branch text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.users u where u.auth_id = auth.uid()
      and lower(coalesce(p_branch, 'Kendari')) in ('kendari', 'raha')
      and lower(btrim(coalesce(nullif(u.hak_akses_cabang, ''), u.cabang, '')))
        in ('semua', lower(coalesce(p_branch, 'Kendari')))
  )
$$;

create function sla_account_private.work_role_member(p_names text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.users u
    join regexp_split_to_table(coalesce(p_names, ''), ',') AS members(name) on
      lower(regexp_replace(btrim(members.name), '\s+', ' ', 'g')) =
        lower(regexp_replace(btrim(u.nama_asli), '\s+', ' ', 'g'))
    where u.auth_id = auth.uid() and nullif(btrim(u.nama_asli), '') is not null
  )
$$;

create policy sla_work_role_ticket_read on public.tiket as restrictive for select to authenticated
  using ((select sla_account_private.current_work_role()) = ''
    or (sla_account_private.work_role_branch(cabang) and
      ((select sla_account_private.current_work_role()) = 'sales'
        or ((select sla_account_private.current_work_role()) = 'teknisi' and sla_account_private.work_role_member(teknisi)))));
create policy sla_work_role_ticket_update on public.tiket as restrictive for update to authenticated
  using ((select sla_account_private.current_work_role()) = ''
    or ((select sla_account_private.current_work_role()) = 'teknisi'
      and sla_account_private.work_role_branch(cabang) and sla_account_private.work_role_member(teknisi)))
  with check ((select sla_account_private.current_work_role()) = ''
    or ((select sla_account_private.current_work_role()) = 'teknisi'
      and sla_account_private.work_role_branch(cabang) and sla_account_private.work_role_member(teknisi)));
create policy sla_work_role_ticket_insert on public.tiket as restrictive for insert to authenticated
  with check ((select sla_account_private.current_work_role()) = '');
create policy sla_work_role_ticket_delete on public.tiket as restrictive for delete to authenticated
  using ((select sla_account_private.current_work_role()) = '');

create function sla_account_private.guard_work_role_ticket()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  v_allowed constant text[] := array['status','keterangan','deskripsi_pekerjaan_ba','nama_customer','kritik_saran',
    'tanda_tangan','waktu_respon','status_sla_respon','waktu_selesai','status_sla','admin_sla','cabang'];
begin
  if current_user <> 'authenticated' or sla_account_private.current_work_role() is distinct from 'teknisi' then
    return new;
  end if;
  if (to_jsonb(new) - v_allowed) is distinct from (to_jsonb(old) - v_allowed)
    or coalesce(new.cabang, 'Kendari') is distinct from coalesce(old.cabang, 'Kendari') then
    raise sqlstate 'PT403' using message = 'Peran Teknisi hanya dapat memperbarui progres dan dokumen tiket.';
  end if;
  if length(coalesce(old.tanda_tangan, '')) > 50 and (
    new.tanda_tangan is distinct from old.tanda_tangan
    or (nullif(old.nama_customer, '') is not null and new.nama_customer is distinct from old.nama_customer)) then
    raise sqlstate 'PT403' using message = 'Nama PIC dan tanda tangan tersimpan tetap dikunci.';
  end if;
  new.admin_sla := old.admin_sla;
  return new;
end $$;
create trigger sla_001_guard_work_role_ticket before update on public.tiket
  for each row execute function sla_account_private.guard_work_role_ticket();

create policy sla_work_role_sales_read on public.penjualan as restrictive for select to authenticated
  using ((select sla_account_private.current_work_role()) = ''
    or ((select sla_account_private.current_work_role()) = 'sales' and sla_account_private.work_role_branch(cabang)));
create policy sla_work_role_sales_insert on public.penjualan as restrictive for insert to authenticated
  with check ((select sla_account_private.current_work_role()) = '');
create policy sla_work_role_sales_update on public.penjualan as restrictive for update to authenticated
  using ((select sla_account_private.current_work_role()) = '') with check ((select sla_account_private.current_work_role()) = '');
create policy sla_work_role_sales_delete on public.penjualan as restrictive for delete to authenticated
  using ((select sla_account_private.current_work_role()) = '');

create policy sla_work_role_prospect_scope on public.prospek as restrictive for all to authenticated
  using ((select sla_account_private.current_work_role()) = ''
    or ((select sla_account_private.current_work_role()) = 'sales' and sla_account_private.work_role_branch(cabang)))
  with check ((select sla_account_private.current_work_role()) = ''
    or ((select sla_account_private.current_work_role()) = 'sales' and sla_account_private.work_role_branch(cabang)
      and sla_account_private.work_role_member(sales_penanggung_jawab)));
create policy sla_work_role_prospect_update on public.prospek as restrictive for update to authenticated
  using ((select sla_account_private.current_work_role()) = '' or sla_account_private.work_role_member(sales_penanggung_jawab));
create policy sla_work_role_prospect_delete on public.prospek as restrictive for delete to authenticated
  using ((select sla_account_private.current_work_role()) = '');

create policy sla_work_role_warranty_read on public.garansi as restrictive for select to authenticated
  using ((select sla_account_private.current_work_role()) = ''
    or (sla_account_private.work_role_branch(cabang) and ((select sla_account_private.current_work_role()) = 'sales'
      or exists (select 1 from public.tiket t where coalesce(t.cabang,'Kendari') = coalesce(garansi.cabang,'Kendari')
        and garansi.referensi_tiket_nota in (t.id_tiket, nullif(btrim(t.no_transaksi), ''))))));
create policy sla_work_role_warranty_insert on public.garansi as restrictive for insert to authenticated
  with check ((select sla_account_private.current_work_role()) = '');
create policy sla_work_role_warranty_update on public.garansi as restrictive for update to authenticated
  using ((select sla_account_private.current_work_role()) = '') with check ((select sla_account_private.current_work_role()) = '');
create policy sla_work_role_warranty_delete on public.garansi as restrictive for delete to authenticated
  using ((select sla_account_private.current_work_role()) = '');

do $$
begin
  if to_regclass('public.database_klien') is not null then
    create policy sla_work_role_crm on public.database_klien as restrictive for all to authenticated
      using ((select sla_account_private.current_work_role()) = '')
      with check ((select sla_account_private.current_work_role()) = '');
  end if;
end $$;

revoke all on function public.sla_work_role_context(text), public.sla_set_work_roles(text, boolean),
  public.sla_work_role_roster() from public, anon;
grant execute on function public.sla_work_role_context(text), public.sla_set_work_roles(text, boolean),
  public.sla_work_role_roster() to authenticated;
revoke all on function sla_account_private.work_role(uuid, uuid), sla_account_private.current_work_role(),
  sla_account_private.work_role_branch(text), sla_account_private.work_role_member(text),
  sla_account_private.guard_work_role_ticket() from public, anon;
grant execute on function sla_account_private.work_role(uuid, uuid) to service_role;
grant execute on function sla_account_private.current_work_role(), sla_account_private.work_role_branch(text),
  sla_account_private.work_role_member(text) to authenticated, service_role;

-- Service-role ticket handlers pass the session ID verified by Auth. Looking
-- it up in this transaction keeps a revoked selection from authorizing writes.
create function sla_account_private.work_role_actor(p_actor uuid, p_primary text, p_session text)
returns text language plpgsql stable security invoker set search_path = '' as $$
declare
  v_role text;
begin
  v_role := sla_account_private.work_role(p_actor, case when p_session ~*
    '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then p_session::uuid end);
  if v_role is null then
    raise sqlstate 'PT403' using message = 'Peran kerja pada sesi ini tidak tersedia.';
  end if;
  return coalesce(nullif(v_role, ''), lower(btrim(p_primary)));
end $$;
revoke all on function sla_account_private.work_role_actor(uuid, text, text) from public, anon, authenticated;
grant execute on function sla_account_private.work_role_actor(uuid, text, text) to service_role;

create function sla_account_private.work_role_enrolled(p_actor uuid, p_active_only boolean default true)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from sla_account_private.work_role_enrollments where auth_id = p_actor and (enabled or not p_active_only)
  )
$$;
revoke all on function sla_account_private.work_role_enrolled(uuid, boolean) from public, anon, authenticated;
grant execute on function sla_account_private.work_role_enrolled(uuid, boolean) to service_role;

create function sla_account_private.guard_work_role_profile()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if lower(btrim(new.role)) is distinct from 'sales' and sla_account_private.work_role_enrolled(old.auth_id) then
    raise sqlstate 'PT409' using message = 'Lepas peran Teknisi tambahan sebelum mengubah peran utama.';
  end if;
  return new;
end $$;
revoke all on function sla_account_private.guard_work_role_profile() from public, anon, authenticated;
create trigger sla_guard_work_role_profile before update of role on public.users
  for each row execute function sla_account_private.guard_work_role_profile();

create or replace function sla_sales_private.can_scope(p_cabang text, p_owner text default null, p_manage boolean default false)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  u public.users%rowtype;
  r text := sla_account_private.current_work_role();
begin
  if r is null or auth.uid() is null or not sla_account_private.allowed() then return false; end if;
  if (select count(*) from public.users where auth_id = auth.uid()) <> 1 then return false; end if;
  select * into u from public.users where auth_id = auth.uid();
  r := coalesce(nullif(r, ''), lower(btrim(u.role)));
  if p_cabang not in ('Kendari', 'Raha') or r not in ('admin', 'admin_raha', 'manager', 'direktur', 'sales') then return false; end if;
  if r = 'admin_raha' and p_cabang <> 'Raha' then return false; end if;
  if coalesce(nullif(u.hak_akses_cabang, ''), u.cabang, '') not in ('Semua', p_cabang) then return false; end if;
  if r <> 'sales' then return true; end if;
  if p_manage or p_owner is null then return false; end if;
  return exists (
    select 1 from regexp_split_to_table(p_owner, '\s*,\s*') n
    where lower(btrim(n)) in (lower(btrim(u.username)), lower(btrim(u.nama_asli)))
  );
end $$;
revoke all on function sla_sales_private.can_scope(text, text, boolean) from public, anon;
grant execute on function sla_sales_private.can_scope(text, text, boolean) to authenticated, service_role;


-- Keep already assigned work attributable after additional access is revoked.
create or replace function public.sla_penilaian_kandidat(p_ticket public.tiket)
returns jsonb language sql stable set search_path='' as $$
  with names as (
    select unnest(public.sla_penilaian_nama(p_ticket.teknisi)) n
    union select unnest(public.sla_penilaian_nama(p_ticket.teknisi_sebelumnya))
    union select unnest(public.sla_penilaian_nama(e->>'dari'))
      from jsonb_array_elements(coalesce(p_ticket.riwayat_penggantian_teknisi,'[]')) e
    union select lower(btrim(e->>'name')) from jsonb_array_elements(coalesce(p_ticket.penilaian_teknisi->'allocation'->'members','[]')) e
  ), profiles as (
    select distinct on (lower(btrim(u.nama_asli))) u.username,u.nama_asli,
      lower(btrim(u.nama_asli)) = any(public.sla_penilaian_nama(p_ticket.teknisi)) as current_assignee
    from public.users u join names n on n.n=lower(regexp_replace(btrim(u.nama_asli),'\s+',' ','g'))
    where (lower(btrim(u.role)) in ('teknisi','freelance')
      or sla_account_private.work_role_enrolled(u.auth_id, false))
      and (lower(coalesce(nullif(btrim(u.hak_akses_cabang),''),u.cabang,''))=lower(coalesce(p_ticket.cabang,'Kendari'))
        or (lower(btrim(u.hak_akses_cabang)) = 'semua' and sla_account_private.work_role_enrolled(u.auth_id, false)))
    order by lower(btrim(u.nama_asli)),case when lower(u.role)='teknisi' then 0 else 1 end,u.username
  ) select coalesce(jsonb_agg(jsonb_build_object('username',username,'name',nama_asli,'current',current_assignee) order by nama_asli),'[]') from profiles;
$$;

-- Existing ticket RPCs resolve the selected role before applying their existing business rules.
create or replace function public.sla_tiket_workflow(p_auth_id uuid,p_id_tiket text,p_action text,p_revision integer,p_request_id uuid,p_patch jsonb,p_context jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare u public.users%rowtype;t public.tiket%rowtype;n public.tiket%rowtype;a public.sla_konteks_pekerjaan_audit%rowtype;
 access text; actor_role text; managing boolean; own_ticket boolean; allowed text[]; key text; category text; evidence text; reason text; handover text;
 event jsonb; context jsonb; fingerprint text; prev_marker text; cnt integer; canonical text; member text; normalized text[]; names text[]:='{}';
begin
 if coalesce(auth.role(),'')<>'service_role' or p_auth_id is null then raise exception 'Sesi server diperlukan.'; end if;
 if p_action not in ('pending','replacement') or p_request_id is null or p_revision is null or p_revision<0 or p_id_tiket !~ '^TKT-[A-Za-z0-9-]+$' then raise exception 'Permintaan tiket tidak valid.'; end if;
 if jsonb_typeof(p_patch) is distinct from 'object' or jsonb_typeof(p_context) is distinct from 'object' then raise exception 'Data formulir tidak valid.'; end if;
 select * into strict u from public.users where auth_id=p_auth_id;
 actor_role := sla_account_private.work_role_actor(p_auth_id, u.role, p_context->>'workSessionId');
 p_context := p_context - 'workSessionId';
 select * into strict t from public.tiket where id_tiket=p_id_tiket for update;
 access:=lower(coalesce(nullif(btrim(u.hak_akses_cabang),''),u.cabang,''));
 managing:=actor_role in ('admin','admin_raha','manager','direktur');
 own_ticket:=lower(regexp_replace(btrim(u.nama_asli),'\s+',' ','g'))=any(public.sla_penilaian_nama(t.teknisi));
 if access not in ('kendari','raha','semua') or (access<>'semua' and access<>lower(coalesce(t.cabang,'Kendari'))) then raise exception 'Cabang tiket di luar hak akses.'; end if;
 if not managing and not (actor_role in ('teknisi','freelance') and own_ticket and p_action='pending') then raise exception 'Anda tidak berhak mengubah alur tiket ini.'; end if;
 fingerprint:=md5(jsonb_build_object('patch',p_patch,'context',p_context)::text);
 select * into a from public.sla_konteks_pekerjaan_audit where request_id=p_request_id;
 if found then
  if a.id_tiket<>p_id_tiket or a.actor_auth_id<>p_auth_id or a.event->>'fingerprint'<>fingerprint then raise exception 'ID permintaan sudah dipakai untuk data berbeda.'; end if;
  return jsonb_build_object('status','sukses','replayed',true,'data',jsonb_build_array(to_jsonb(t)));
 end if;
 if t.versi_workflow<>p_revision then raise exception 'Tiket sudah berubah. Muat ulang sebelum menyimpan agar riwayat tidak tertimpa.'; end if;
 if t.status in ('Cancel','Batal','Selesai','Closed') then raise exception 'Tiket tertutup memerlukan koreksi tercatat, bukan pending atau pergantian baru.'; end if;
 if p_action='pending' then
  allowed:=array['status','keterangan','deskripsi_pekerjaan_ba','nama_customer','kritik_saran','tanda_tangan','cabang','admin_sla','waktu_respon','status_sla_respon','waktu_selesai','status_sla'];
 else
  allowed:=array['merk_mesin','serial_number','pemeriksaan_serial','lokasi_pemasangan_latitude','lokasi_pemasangan_longitude','no_transaksi','target_sla_jam','klien_lokasi','jenis_pekerjaan','teknisi','sales','target_sla_respon_jam','nilai_penjualan','no_wa_klien','cabang','admin_sla','tanda_tangan','nama_customer','teknisi_sebelumnya','penalti_teknisi_lama','tenggat_pengganti','waktu_respon','tenggat_respon','keterangan'];
 end if;
 for key in select jsonb_object_keys(p_patch) loop if not key=any(allowed) then raise exception 'Kolom tidak diizinkan: %',key; end if; end loop;
 n:=jsonb_populate_record(t,p_patch);
 if coalesce(n.cabang,'Kendari') is distinct from coalesce(t.cabang,'Kendari') then raise exception 'Cabang tiket tidak dapat dipindahkan melalui form ini.'; end if;
 if length(coalesce(t.tanda_tangan,''))>50 and (n.tanda_tangan is distinct from t.tanda_tangan or nullif(t.nama_customer,'') is not null and n.nama_customer is distinct from t.nama_customer) then raise exception 'Nama PIC dan tanda tangan tersimpan tetap dikunci.'; end if;
 category:=p_context->>'category'; evidence:=btrim(coalesce(p_context->>'evidence',''));reason:=btrim(coalesce(p_context->>'reason',''));handover:=btrim(coalesce(p_context->>'handover',''));
 if category is null then raise exception 'Pilih kategori.'; end if;
 if p_action='pending' and (length(evidence)<5 or length(evidence)>2000) then raise exception 'Isi rujukan bukti kendala minimal 5 karakter.'; end if;
 if length(reason)>2000 or length(handover)>4000 then raise exception 'Catatan terlalu panjang.'; end if;
 event:=jsonb_build_object('id',p_request_id,'kind',p_action,'at',statement_timestamp(),'category',category,'evidence',evidence,'reason',reason,'actor',u.username,'actorName',u.nama_asli,'technicians',t.teknisi,'fingerprint',fingerprint,'reviewStatus','unreviewed');
 if p_action='pending' then
  if n.status is distinct from 'Pending' or category not in ('client_approval','site_unavailable','parts_vendor','technical_internal','other') or length(reason)<5 then raise exception 'Lengkapi status Pending, kategori kendala, dan log penjelasan minimal 5 karakter.'; end if;

  n.waktu_selesai:=null;n.status_sla:='DIPENDING';
  if t.waktu_respon is null and t.status in ('Menunggu','Claim Garansi') then n.waktu_respon:=statement_timestamp();n.status_sla_respon:=case when t.tenggat_respon is not null and statement_timestamp()>t.tenggat_respon then 'GAGAL' else 'TERPENUHI' end;
  else n.waktu_respon:=t.waktu_respon;n.status_sla_respon:=t.status_sla_respon;end if;

  n.keterangan:=concat_ws(E'\n\n',nullif(t.keterangan,''),'['||to_char(statement_timestamp() at time zone 'Asia/Makassar','DD/MM/YYYY, HH24.MI')||'] ➔ Pending'||E'\n '||reason);
 else
  event:=event-'evidence';
  if not managing or category not in ('rotation_schedule','specialist_support','client_request','execution_issue','other') or length(reason)<5 or length(handover)<10 then raise exception 'Pergantian memerlukan admin, alasan, serta hasil dan sisa pekerjaan minimal 10 karakter.'; end if;
  if t.penilaian_teknisi->'achievement' is not null or t.penilaian_teknisi->'bonusSnapshot' is not null then raise exception 'Pembagian pencapaian/bonus sudah dikunci; pergantian memerlukan koreksi Manajemen.'; end if;
  normalized:=public.sla_penilaian_nama(n.teknisi);
  if cardinality(public.sla_penilaian_nama(t.teknisi))=0 or normalized=public.sla_penilaian_nama(t.teknisi) then raise exception 'Pilih perubahan teknisi pada tiket yang sudah ditugaskan.'; end if;
  if cardinality(normalized)>32 then raise exception 'Maksimal 32 teknisi.'; end if;
  foreach member in array normalized loop
   select count(*),max(x.nama_asli) into cnt,canonical from public.users x where lower(regexp_replace(btrim(x.nama_asli),'\s+',' ','g'))=member and (lower(x.role) in ('teknisi','freelance') or (lower(x.role) = 'sales' and x.account_active and not x.account_sync_pending and sla_account_private.work_role_enrolled(x.auth_id))) and public.sla_gaji_cabang(x)=coalesce(t.cabang,'Kendari');
   if cnt<>1 then raise exception 'Teknisi penerima harus memiliki profil unik di cabang tiket.'; end if;
   names:=array_append(names,canonical);
  end loop;
  n.teknisi:=coalesce(nullif(array_to_string(names,', '),''),'Belum Ditugaskan');
  if n.target_sla_jam is null or n.target_sla_jam !~ '^\d+(\.\d+)?$' or n.target_sla_jam::numeric<=0 or n.target_sla_jam::numeric>1000 or coalesce(n.target_sla_respon_jam,0)<=0 or n.target_sla_respon_jam>1000 then raise exception 'Target SLA harus lebih dari 0 dan maksimal 1000 jam.'; end if;
  n.teknisi_sebelumnya:=t.teknisi;
  n.penalti_teknisi_lama:=t.teknisi||' | Respon: '||coalesce(t.status_sla_respon,'AMAN')||' | Kerja: '||coalesce(t.status_sla,'AMAN');
  if coalesce((p_context->>'resetSla')::boolean,false) then
   n.tenggat_pengganti:=case when cardinality(names)>0 then public.sla_tenggat_pengerjaan(statement_timestamp(),n.target_sla_jam::numeric,coalesce(t.cabang,'Kendari')) else null end;
   n.tenggat_respon:=case when cardinality(names)>0 then public.sla_tenggat_pengerjaan(statement_timestamp(),n.target_sla_respon_jam,coalesce(t.cabang,'Kendari')) else null end;
   n.waktu_respon:=null;
  else n.tenggat_pengganti:=t.tenggat_pengganti;n.tenggat_respon:=t.tenggat_respon;n.waktu_respon:=t.waktu_respon;end if;
  event:=event||jsonb_build_object('from',t.teknisi,'to',n.teknisi,'handover',handover,'resetSla',coalesce((p_context->>'resetSla')::boolean,false),'previousWorkDeadline',t.tenggat_waktu,'previousResponseDeadline',t.tenggat_respon);
  n.keterangan:=concat_ws(E'\n\n',nullif(t.keterangan,''),'['||to_char(statement_timestamp() at time zone 'Asia/Makassar','DD/MM/YYYY, HH24.MI')||'] 🔄 PERGANTIAN TEKNISI'||E'\nDari: '||t.teknisi||E'\nKe: '||n.teknisi);
 end if;
 context:=coalesce(t.konteks_pekerjaan,jsonb_build_object('version',1,'events','[]'::jsonb));
 if jsonb_array_length(context->'events')>=1000 then raise exception 'Riwayat alasan perlu diarsipkan oleh Manajemen.'; end if;
 context:=jsonb_set(context,'{events}',coalesce(context->'events','[]')||jsonb_build_array(event));
 prev_marker:=current_setting('sla.workflow_write',true);perform set_config('sla.workflow_write','on',true);
 update public.tiket set status=n.status,keterangan=n.keterangan,deskripsi_pekerjaan_ba=n.deskripsi_pekerjaan_ba,nama_customer=n.nama_customer,kritik_saran=n.kritik_saran,tanda_tangan=n.tanda_tangan,
  admin_sla=n.admin_sla,waktu_respon=n.waktu_respon,status_sla_respon=n.status_sla_respon,waktu_selesai=n.waktu_selesai,status_sla=n.status_sla,
  merk_mesin=n.merk_mesin,serial_number=n.serial_number,pemeriksaan_serial=n.pemeriksaan_serial,lokasi_pemasangan_latitude=n.lokasi_pemasangan_latitude,lokasi_pemasangan_longitude=n.lokasi_pemasangan_longitude,no_transaksi=n.no_transaksi,target_sla_jam=n.target_sla_jam,klien_lokasi=n.klien_lokasi,jenis_pekerjaan=n.jenis_pekerjaan,teknisi=n.teknisi,sales=n.sales,target_sla_respon_jam=n.target_sla_respon_jam,nilai_penjualan=n.nilai_penjualan,no_wa_klien=n.no_wa_klien,
  teknisi_sebelumnya=n.teknisi_sebelumnya,penalti_teknisi_lama=n.penalti_teknisi_lama,tenggat_pengganti=n.tenggat_pengganti,tenggat_respon=n.tenggat_respon,konteks_pekerjaan=context
 where id_tiket=p_id_tiket returning * into t;
 perform set_config('sla.workflow_write',coalesce(prev_marker,''),true);
 insert into public.sla_konteks_pekerjaan_audit(id_tiket,cabang,request_id,actor_username,actor_auth_id,action,event) values(t.id_tiket,coalesce(t.cabang,'Kendari'),p_request_id,u.username,p_auth_id,p_action,event);
 return jsonb_build_object('status','sukses','replayed',false,'data',jsonb_build_array(to_jsonb(t)));
end $$;

create or replace function public.sla_mulai_tiket_di_lokasi(p_auth_id uuid,p_id_tiket text,p_revision integer,p_request_id uuid,p_patch jsonb,p_location jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare u public.users%rowtype; t public.tiket%rowtype; n public.tiket%rowtype; access text; actor_role text; key text;
 latitude double precision; longitude double precision; accuracy double precision; captured timestamptz; distance double precision; fingerprint text;
begin
 if current_user not in ('postgres','service_role') or p_auth_id is null then raise exception 'Sesi server diperlukan.'; end if;
 if p_id_tiket is null or p_id_tiket !~ '^TKT-[A-Za-z0-9-]+$' or p_request_id is null or p_revision is null or p_revision<0
  or jsonb_typeof(p_patch) is distinct from 'object' or jsonb_typeof(p_location) is distinct from 'object' then raise exception 'Permintaan lokasi tiket tidak valid.'; end if;
 select * into strict u from public.users where auth_id=p_auth_id;
 actor_role := sla_account_private.work_role_actor(p_auth_id, u.role, p_location->>'workSessionId');
 p_location := p_location - 'workSessionId';
 select * into strict t from public.tiket where id_tiket=p_id_tiket for update;
 access:=lower(coalesce(nullif(btrim(u.hak_akses_cabang),''),u.cabang,''));
 if access not in ('kendari','raha','semua') or (access<>'semua' and access<>lower(coalesce(t.cabang,'Kendari'))) then raise exception 'Cabang tiket di luar hak akses.'; end if;
 if actor_role not in ('teknisi','freelance') or not coalesce(lower(regexp_replace(btrim(u.nama_asli),'\s+',' ','g'))=any(public.sla_penilaian_nama(t.teknisi)),false) then raise exception 'Hanya teknisi yang ditugaskan dapat memulai tiket ini.'; end if;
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

CREATE OR REPLACE FUNCTION public.sla_penilaian_tiket(p_auth_id uuid, p_id_tiket text, p_action text, p_revision integer DEFAULT 0, p_data jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare actor_role text; check_ticket public.tiket%rowtype; saved_weight numeric; saved_performance numeric; grade_deadline timestamptz; grade_closed boolean; request jsonb; u public.users%rowtype; t public.tiket%rowtype; a jsonb; prev jsonb; candidates jsonb; members jsonb;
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
  actor_role := sla_account_private.work_role_actor(p_auth_id, u.role, p_data->>'workSessionId');
  p_data := p_data - 'workSessionId';
  managing:=actor_role in ('admin','admin_raha','manager','direktur');
  candidates:=public.sla_penilaian_kandidat(t);
  own_ticket:=lower(btrim(u.nama_asli))=any(public.sla_penilaian_nama(coalesce(t.teknisi,'')||','||coalesce(t.teknisi_sebelumnya,'')))
    or exists(select 1 from jsonb_array_elements(candidates) e where lower(btrim(e->>'name'))=lower(btrim(u.nama_asli)))
    or exists(select 1 from jsonb_array_elements(coalesce(t.penilaian_teknisi->'allocation'->'members','[]')) e where lower(btrim(e->>'name'))=lower(btrim(u.nama_asli)));
  if not managing and not (actor_role in ('teknisi','freelance') and own_ticket) then raise exception 'Akses penilaian tiket ditolak.'; end if;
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
  if p_action='reviseAllocation' then
    if not managing or own_ticket then
      raise exception 'Revisi kontribusi memerlukan admin cabang yang bukan pelaksana/penerima.';
    end if;
    if coalesce((a->>'revision')::integer,0)<>p_revision then
      raise exception 'Penilaian sudah berubah. Muat ulang sebelum menyimpan.';
    end if;
    if jsonb_typeof(a->'achievement') is distinct from 'object' then
      raise exception 'Gunakan penetapan kontribusi biasa sebelum pencapaian disahkan.';
    end if;
    if t.status is distinct from 'Selesai' or not public.sla_tiket_perlu_grade(t)
      or not public.sla_achievement_ticket_eligible(t) then
      raise exception 'Revisi kontribusi hanya untuk pencapaian tiket selesai yang masih berhak atas poin teknisi.';
    end if;
    if t.status_pembayaran='Lunas' and a->'bonusSnapshot' is null then
      raise exception 'Pembagian bonus yang sudah cair perlu diverifikasi sebelum merevisi kontribusi.';
    end if;
    reason:=btrim(coalesce(p_data->>'reason',''));
    if length(reason)<10 or length(reason)>2000
      or coalesce((p_data->>'teamConfirmed')::boolean,false) is not true then
      raise exception 'Isi alasan revisi 10–2000 karakter dan konfirmasi pembahasan tim.';
    end if;
    mode:=p_data->>'mode';
    if mode is null or mode not in ('equal','custom') then raise exception 'Mode pembagian tidak valid.'; end if;
    members:=p_data->'members';
    if jsonb_typeof(members) is distinct from 'array' or jsonb_array_length(members) not between 1 and 32 then
      raise exception 'Konfirmasi 1 sampai 32 pelaksana.';
    end if;
    cnt:=jsonb_array_length(members); i:=0; total:=0; duplicate_names:='{}';
    for m in select e from jsonb_array_elements(members) e loop
      select e into c from jsonb_array_elements(candidates) e where e->>'username'=m->>'username';
      if c is null or lower(btrim(c->>'name'))=any(duplicate_names) then
        raise exception 'Pelaksana harus berasal dari penugasan/riwayat tiket dan tidak boleh ganda.';
      end if;
      duplicate_names:=array_append(duplicate_names,lower(btrim(c->>'name')));
      share:=case when mode='equal' then (1000000/cnt + case when i<1000000%cnt then 1 else 0 end)/10000.0 else (m->>'share')::numeric end;
      if share is null or share<0 or share>100 or share<>round(share,4) then
        raise exception 'Persentase 0–100, maksimal 4 angka desimal.';
      end if;
      total:=total+share;
      members:=jsonb_set(members,array[i::text],jsonb_build_object('username',c->>'username','name',c->>'name','share',share));
      i:=i+1;
    end loop;
    if total<>100 then raise exception 'Total persentase kontribusi harus tepat 100%%.'; end if;
    recipient:=exists(select 1 from jsonb_array_elements(members) e
      where lower(btrim(e->>'name'))=lower(btrim(u.nama_asli)) and (e->>'share')::numeric>0);
    if recipient then raise exception 'Admin yang juga penerima poin memerlukan revisi oleh admin lain.'; end if;
    a:=jsonb_set(a,'{allocation}',jsonb_build_object('mode',mode,'status','approved','automatic',false,
      'members',members,'reason',reason,'teamConfirmed',true,'decisionMode','revision',
      'proposedBy',p_auth_id,'proposedName',u.nama_asli,'proposedAt',statement_timestamp(),
      'approvedBy',p_auth_id,'approvedName',u.nama_asli,'approvedAt',statement_timestamp(),
      'assignment',array_to_string(public.sla_penilaian_nama(t.teknisi),',')));
    -- Correct shares without changing the approved grade, points or completion date.
    a:=jsonb_set(a,'{achievement,members}',members);
    a:=jsonb_set(a,'{revision}',to_jsonb(p_revision+1));
    update public.tiket set penilaian_teknisi=a where id_tiket=p_id_tiket returning penilaian_teknisi into a;
    if a->'bonusSnapshot' is distinct from prev->'bonusSnapshot'
      or a->'grade' is distinct from prev->'grade'
      or ((a->'achievement')-'members') is distinct from ((prev->'achievement')-'members') then
      raise exception 'Revisi kontribusi tidak boleh mengubah grade, total pencapaian atau bonus yang sudah cair.';
    end if;
    insert into public.sla_penilaian_tiket_audit(id_tiket,cabang,actor_auth_id,actor_username,tindakan,sebelum,sesudah)
      values(p_id_tiket,coalesce(t.cabang,'Kendari'),p_auth_id,u.username,'reviseAllocation',prev,a);
    return jsonb_build_object('status','sukses','assessment',a,'candidates',candidates,
      'bonusFrozen',a->'bonusSnapshot' is not null);
  end if;

  if p_action='setTechnicianPoints' then
    if not managing or own_ticket then raise exception 'Penetapan kontribusi poin memerlukan admin cabang yang bukan pelaksana/penerima.'; end if;
    if coalesce((a->>'revision')::integer,0)<>p_revision then raise exception 'Penilaian sudah berubah. Muat ulang sebelum menyimpan.'; end if;
    mode:=p_data->>'mode';reason:=btrim(coalesce(p_data->>'reason',''));
    if mode is null or mode not in ('eligible','excluded') or length(reason)<10 or length(reason)>2000 then raise exception 'Pilih kontribusi dan isi alasan/bukti minimal 10 karakter.'; end if;
    check_ticket:=t;check_ticket.penilaian_teknisi:=a-'technicianPoints';
    if mode='eligible' and not public.sla_achievement_ticket_eligible(check_ticket) then raise exception 'Tiket ini tidak berhak mendapat poin pencapaian teknisi.'; end if;
    saved_weight:=coalesce((a->'technicianPoints'->>'savedWeight')::numeric,t.bobot_poin,0);
    saved_performance:=coalesce((a->'technicianPoints'->>'savedPerformance')::numeric,t.poin_performa,0);
    if a is null then
      a:=jsonb_build_object('version',1,'revision',0,'startedAt',statement_timestamp(),'allocation',public.sla_penilaian_bagi_rata(t));
      if t.status_pembayaran='Lunas' then
        a:=jsonb_set(a,'{allocation}',public.sla_penilaian_bagi_rata(t,true));
        a:=jsonb_set(a,'{bonusSnapshot}',jsonb_build_object('members',a->'allocation'->'members','frozenAt',coalesce(t.tanggal_lunas,public.sla_gaji_sekarang()),'legacy',true));
      end if;
    end if;
    a:=jsonb_set(a,'{technicianPoints}',jsonb_build_object('status',mode,'reason',reason,'reviewedBy',p_auth_id,'reviewedName',u.nama_asli,'reviewedAt',statement_timestamp(),'source','admin','savedWeight',saved_weight,'savedPerformance',saved_performance));
    a:=jsonb_set(a,'{revision}',to_jsonb(p_revision+1));
    update public.tiket set penilaian_teknisi=a,bobot_poin=case when mode='excluded' then 0 else saved_weight end,poin_performa=case when mode='excluded' then 0 else saved_performance end
      where id_tiket=p_id_tiket returning penilaian_teknisi into a;
    insert into public.sla_penilaian_tiket_audit(id_tiket,cabang,actor_auth_id,actor_username,tindakan,sebelum,sesudah)
      values(p_id_tiket,coalesce(t.cabang,'Kendari'),p_auth_id,u.username,'setTechnicianPoints',prev,a);
    return jsonb_build_object('status','sukses','assessment',a,'candidates',candidates);
  end if;
  if p_action in ('proposeGrade','approveGrade','rejectGrade','postAchievement') and not public.sla_tiket_perlu_grade(t) then
    raise exception 'Tiket ini tidak perlu grade atau masih menunggu tinjauan kontribusi teknisi. Periksa aturan poin pada tiket.';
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

notify pgrst, 'reload schema';
commit;
