begin;
set local lock_timeout = '3s';

-- A single payroll/attendance identity keeps its primary role. Only the
-- Sales + Teknisi pair can be enrolled, with one choice per Auth session.
create or replace function sla_account_private.guard_work_role_profile()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if lower(btrim(new.role)) is distinct from lower(btrim(old.role))
     and sla_account_private.work_role_enrolled(old.auth_id) then
    raise sqlstate 'PT409' using message = 'Lepas peran ' ||
      case when lower(btrim(old.role)) = 'sales' then 'Teknisi' else 'Sales' end ||
      ' tambahan sebelum mengubah peran utama.';
  end if;
  return new;
end $$;

-- Both entry points lock the same employee before validating scope and
-- updating enrollment. Only the service can pass a validated profile.
create function sla_account_private.set_work_roles(
  p_actor uuid, p_username text, p_enabled boolean, p_profile jsonb
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  a public.users%rowtype;
  t public.users%rowtype;
  admin_scope text;
  target_scope text;
  primary_role text;
begin
  select * into strict a from public.users where auth_id = p_actor for share;
  admin_scope := lower(btrim(coalesce(nullif(a.hak_akses_cabang,''),a.cabang,'')));
  if not a.account_active or a.account_sync_pending or p_enabled is null
     or coalesce(lower(btrim(a.role)),'') not in ('admin','admin_raha') then
    raise sqlstate 'PT403' using message = 'Hanya admin aktif dapat mengatur peran kerja.';
  end if;
  select * into strict t from public.users where username = p_username for update;
  target_scope := lower(btrim(coalesce(nullif(t.hak_akses_cabang,''),t.cabang,'')));
  primary_role := lower(btrim(coalesce(t.role,'')));
  if t.auth_id is null or t.auth_id = p_actor or target_scope not in ('kendari','raha','semua')
     or (admin_scope <> 'semua' and admin_scope <> target_scope)
     or (lower(btrim(a.role)) = 'admin_raha' and (admin_scope <> 'raha' or target_scope <> 'raha')) then
    raise sqlstate 'PT403' using message = 'Profil berada di luar hak akses admin.';
  end if;
  -- The legacy Raha shortcut remains limited to adding Teknisi to Sales.
  if (p_profile is not null or primary_role = 'teknisi')
     and (lower(btrim(a.role)) <> 'admin' or admin_scope not in ('kendari','semua')) then
    raise sqlstate 'PT403' using message = 'Hanya Admin Kendari dapat menambahkan peran Sales.';
  end if;
  if primary_role not in ('teknisi','sales') or not t.account_active or t.account_sync_pending then
    raise sqlstate 'PT403' using message = 'Pilih akun Teknisi atau Sales yang aktif.';
  end if;

  if p_profile is not null then
    if (p_profile->>'auth_id')::uuid is distinct from t.auth_id
       or p_profile->>'role' is distinct from primary_role
       or (p_profile->>'gaji_pokok')::numeric is distinct from coalesce(t.gaji_pokok,0)
       or coalesce(p_profile->>'hak_akses_cabang','') not in ('Kendari','Raha')
       or (admin_scope <> 'semua' and lower(p_profile->>'hak_akses_cabang') <> admin_scope) then
      raise sqlstate 'PT409' using message = 'Profil berubah atau cabang tidak sesuai. Muat ulang profil.';
    end if;
    update public.users set nama_asli = p_profile->>'nama_asli', email = p_profile->>'email',
      no_wa = p_profile->>'no_wa', hak_akses_cabang = p_profile->>'hak_akses_cabang',
      target_sales_rp = (p_profile->>'target_sales_rp')::numeric
    where username = t.username;
  end if;

  if p_enabled then
    insert into sla_account_private.work_role_enrollments as g(auth_id) values (t.auth_id)
    on conflict (auth_id) do update set enabled = true where not g.enabled;
  else
    update sla_account_private.work_role_enrollments set enabled = false where auth_id = t.auth_id and enabled;
  end if;
  if found then
    delete from sla_account_private.work_role_sessions where auth_id = t.auth_id;
    update public.users set account_session_after = clock_timestamp() where username = t.username;
  end if;
  return p_enabled;
end $$;
revoke all on function sla_account_private.set_work_roles(uuid,text,boolean,jsonb) from public,anon,authenticated;
grant execute on function sla_account_private.set_work_roles(uuid,text,boolean,jsonb) to service_role;

create or replace function public.sla_set_work_roles(p_username text, p_enabled boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not sla_account_private.allowed() then
    raise sqlstate 'PT401' using message = 'Sesi admin sudah tidak aktif.';
  end if;
  return sla_account_private.set_work_roles(auth.uid(),p_username,p_enabled,null);
end $$;

create function public.sla_update_profile_work_roles(p_actor uuid,p_username text,p_enabled boolean,p_profile jsonb)
returns setof public.users language plpgsql security invoker set search_path = '' as $$
begin
  if p_profile is null then raise exception 'Profil wajib diisi.'; end if;
  perform sla_account_private.set_work_roles(p_actor,p_username,p_enabled,p_profile);
  return query select * from public.users where username = p_username;
end $$;
revoke all on function public.sla_update_profile_work_roles(uuid,text,boolean,jsonb) from public,anon,authenticated;
grant execute on function public.sla_update_profile_work_roles(uuid,text,boolean,jsonb) to service_role;

-- Directory membership is independent of the role chosen in a particular
-- session. Never use this predicate as a substitute for session authorization.
create function sla_account_private.has_sales_role(u public.users)
returns boolean language sql stable security invoker set search_path = '' as $$
  select coalesce(lower(btrim(u.role)) = 'sales' or
    (lower(btrim(u.role)) = 'teknisi' and u.account_active and not u.account_sync_pending
     and sla_account_private.work_role_enrolled(u.auth_id)),false)
$$;
revoke all on function sla_account_private.has_sales_role(public.users) from public,anon,authenticated;
grant execute on function sla_account_private.has_sales_role(public.users) to service_role;

create function public.sla_has_sales_role(p_login text)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (select 1 from public.users u where u.username_login = p_login
    and u.account_active and not u.account_sync_pending and sla_account_private.has_sales_role(u))
$$;
revoke all on function public.sla_has_sales_role(text) from public,anon,authenticated;
grant execute on function public.sla_has_sales_role(text) to service_role;

-- Retain the existing session checks, RPC permissions, RLS and business
-- rules. Abort the transaction if a definition no longer matches its version.
do $migration$
declare
  patch record;
  definition text;
begin
  for patch in select * from (values
    ('sla_account_private.work_role(uuid,uuid)',
      $old$lower(btrim(u.role)) = 'sales'$old$,
      $new$lower(btrim(u.role)) in ('sales','teknisi')$new$),
    ('public.sla_work_role_context(text)',
      $old$v_primary is distinct from 'sales'$old$,
      $new$coalesce(v_primary,'') not in ('sales','teknisi')$new$),
    ('public.sla_work_role_roster()',
      $old$lower(btrim(u.role)) = 'sales'$old$,
      $new$lower(btrim(u.role)) in ('sales','teknisi')$new$),
    ('sla_account_private.is_kepala_teknisi()',
      $old$and (select sla_account_private.is_kepala_teknisi(auth.uid()))$old$,
      $new$and (select sla_account_private.workspace_role()) = 'teknisi'
        and (select sla_account_private.is_kepala_teknisi(auth.uid()))$new$),
    ('public.sla_riwayat_serial_perangkat(text,text)',
      $old$,lower(btrim(u.role))$old$,
      $new$,sla_account_private.workspace_role()$new$),
    ('sla_sales_private.save_target(jsonb)',
      $old$lower(trim(role))='sales'$old$,
      $new$sla_account_private.has_sales_role(users)$new$),
    ('sla_account_private.nama_usulan_tiket(jsonb,boolean)',
      $old$when p_sales then lower(btrim(u.role)) = 'sales'$old$,
      $new$when p_sales then sla_account_private.has_sales_role(u)$new$),
    ('sla_sales_private.follow_ticket_progress()',
      $old$u.account_active and lower(btrim(u.role)) = 'sales'$old$,
      $new$u.account_active and sla_account_private.has_sales_role(u)$new$),
    ('public.sla_ops_recipient_allowed(text,text)',
      $old$or lower(role)='sales'$old$,
      $new$or sla_account_private.has_sales_role(users)$new$),
    ('public.sla_ajukan_klaim_sales(text,text,text,text,text)',
      $old$if lower(btrim(u.role)) <> 'sales' then$old$,
      $new$if not sla_account_private.has_sales_role(u) then$new$),
    ('public.sla_respon_klaim_sales(text,text,text,text,text)',
      $old$and lower(btrim(s.role)) = 'sales'$old$,
      $new$and sla_account_private.has_sales_role(s)$new$)
  ) as changes(signature,marker,replacement)
  loop
    definition := pg_get_functiondef(patch.signature::regprocedure);
    if length(definition)-length(replace(definition,patch.marker,'')) <> length(patch.marker) then
      raise exception 'Definisi % berubah. Periksa migrasi peran pegawai.',patch.signature;
    end if;
    execute replace(definition,patch.marker,patch.replacement);
  end loop;
end $migration$;

notify pgrst, 'reload schema';
commit;
