begin;
set local lock_timeout = '3s';

-- Resolve the role from the verified session and staff profile. An enrolled
-- session without a selection must remain blocked by the existing session gate.
create function sla_account_private.workspace_role()
returns text language sql stable security definer set search_path = '' as $$
  select case selected.role
    when '' then (select lower(btrim(u.role)) from public.users u where u.auth_id = (select auth.uid()))
    else selected.role
  end
  from (select (select sla_account_private.current_work_role()) as role) selected
$$;

create function sla_account_private.workspace_branches()
returns text[] language sql stable security definer set search_path = '' as $$
  select case
    when actor.role = 'admin_raha' then array['raha']
    when actor.role = 'sales' or (actor.role <> 'logistik' and branch.scope = 'semua') then array['kendari', 'raha']
    when branch.scope in ('kendari', 'raha') then array[branch.scope]
    else array[]::text[]
  end
  from public.users u
  cross join lateral (select (select sla_account_private.workspace_role()) as role) actor
  cross join lateral (select lower(coalesce(nullif(btrim(u.hak_akses_cabang), ''), btrim(u.cabang))) as scope) branch
  where u.auth_id = (select auth.uid()) and actor.role is not null
$$;

revoke all on function sla_account_private.workspace_role(), sla_account_private.workspace_branches() from public, anon;
grant execute on function sla_account_private.workspace_role(), sla_account_private.workspace_branches() to authenticated;

-- Apply the same branch rule to reads and writes, including both row versions
-- of an UPDATE. Legacy rows without a branch belong to Kendari.
do $$
declare relation text;
begin
  foreach relation in array array['tiket', 'penjualan', 'prospek', 'garansi', 'database_klien'] loop
    execute format($policy$
      create policy sla_workspace_branch on public.%I as restrictive for all to authenticated
        using (lower(coalesce(nullif(btrim(cabang), ''), 'Kendari')) = any ((select sla_account_private.workspace_branches())::text[]))
        with check (lower(coalesce(nullif(btrim(cabang), ''), 'Kendari')) = any ((select sla_account_private.workspace_branches())::text[]))
    $policy$, relation);
  end loop;
end $$;

alter policy sla_work_role_ticket_read on public.tiket using (
  (select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager', 'direktur', 'sales', 'logistik')
  or ((select sla_account_private.workspace_role()) in ('teknisi', 'freelance') and sla_account_private.work_role_member(teknisi))
);
alter policy sla_work_role_ticket_update on public.tiket
  using (
    (select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager')
    or ((select sla_account_private.workspace_role()) in ('teknisi', 'freelance') and sla_account_private.work_role_member(teknisi))
  )
  with check (
    (select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager')
    or ((select sla_account_private.workspace_role()) in ('teknisi', 'freelance') and sla_account_private.work_role_member(teknisi))
  );
alter policy sla_work_role_ticket_insert on public.tiket
  with check ((select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager'));
alter policy sla_work_role_ticket_delete on public.tiket
  using ((select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager'));

create or replace function sla_account_private.guard_work_role_ticket()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  v_allowed constant text[] := array['status','keterangan','deskripsi_pekerjaan_ba','nama_customer','kritik_saran',
    'tanda_tangan','waktu_respon','status_sla_respon','waktu_selesai','status_sla','admin_sla','cabang'];
begin
  if current_user <> 'authenticated' then return new; end if;
  if sla_account_private.workspace_role() not in ('teknisi', 'freelance') then return new; end if;
  if (to_jsonb(new) - v_allowed) is distinct from (to_jsonb(old) - v_allowed)
    or coalesce(nullif(btrim(new.cabang), ''), 'Kendari') is distinct from coalesce(nullif(btrim(old.cabang), ''), 'Kendari') then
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

alter policy sla_work_role_sales_read on public.penjualan
  using ((select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager', 'direktur', 'sales'));
alter policy sla_work_role_sales_insert on public.penjualan
  with check ((select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager'));
alter policy sla_work_role_sales_update on public.penjualan
  using ((select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager'))
  with check ((select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager'));
alter policy sla_work_role_sales_delete on public.penjualan
  using ((select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager'));

alter policy sla_work_role_prospect_scope on public.prospek
  using ((select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager', 'direktur', 'sales'))
  with check (
    (select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager')
    or ((select sla_account_private.workspace_role()) = 'sales' and sla_account_private.work_role_member(sales_penanggung_jawab))
  );
alter policy sla_work_role_prospect_update on public.prospek using (
  (select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager')
  or ((select sla_account_private.workspace_role()) = 'sales' and sla_account_private.work_role_member(sales_penanggung_jawab))
);
alter policy sla_work_role_prospect_delete on public.prospek
  using ((select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager'));

-- Ticket RLS also filters this uncorrelated set of warranty references.
alter policy sla_work_role_warranty_read on public.garansi using (
  (select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager', 'direktur', 'sales')
  or ((select sla_account_private.workspace_role()) in ('teknisi', 'freelance') and (
    lower(coalesce(nullif(btrim(garansi.cabang), ''), 'Kendari')), garansi.referensi_tiket_nota
  ) in (
    select lower(coalesce(nullif(btrim(t.cabang), ''), 'Kendari')), refs.reference
    from public.tiket t
    cross join lateral (values (t.id_tiket), (nullif(btrim(t.no_transaksi), ''))) refs(reference)
    where refs.reference is not null
  ))
);
alter policy sla_work_role_warranty_insert on public.garansi
  with check ((select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager'));
alter policy sla_work_role_warranty_update on public.garansi
  using ((select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager'))
  with check ((select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager'));
alter policy sla_work_role_warranty_delete on public.garansi
  using ((select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager'));

alter policy sla_work_role_crm on public.database_klien
  using ((select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager', 'direktur'))
  with check ((select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager'));
create policy sla_workspace_crm_delete on public.database_klien as restrictive for delete to authenticated
  using ((select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager'));

-- Keep the existing completion trigger working for assigned technicians with
-- no prospect access. The trigger only reconciles prospects for its own ticket.
create or replace function sla_sales_private.close_prospects_from_completed_ticket()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if sla_sales_private.closing_name(new.status) not in ('selesai', 'closed', 'closing') then return null; end if;
  update public.prospek p set status_prospek = 'Closing / Deal'
  where sla_sales_private.closing_active(p.status_prospek)
    and sla_sales_private.closing_branch(p.cabang) = sla_sales_private.closing_branch(new.cabang)
    and sla_sales_private.closing_phone(p.no_wa) = sla_sales_private.closing_phone(new.no_wa_klien)
    and sla_sales_private.completed_ticket_for_prospect(p.cabang, p.no_wa, p.sales_penanggung_jawab, p.nama_calon_customer) = new.id_tiket;
  return null;
end $$;
revoke all on function sla_sales_private.close_prospects_from_completed_ticket() from public, anon, authenticated, service_role;

create or replace function sla_sales_private.guard_closing()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  actor_role text;
  previous text := '';
  target text := sla_sales_private.closing_name(new.status_prospek);
  source_ticket text;
  scope_branch text;
begin
  if current_user = 'authenticated' then actor_role := sla_account_private.workspace_role(); end if;
  if tg_op = 'UPDATE' then
    previous := sla_sales_private.closing_name(old.status_prospek);
    if actor_role = 'sales' and previous ~ 'closing|deal' and target <> previous then
      raise exception 'Closing mengikuti status tiket dan tidak dapat diubah manual oleh sales.';
    end if;
  end if;
  if sla_sales_private.closing_active(new.status_prospek) or target ~ 'closing|deal' then
    source_ticket := sla_sales_private.completed_ticket_for_prospect(new.cabang, new.no_wa, new.sales_penanggung_jawab, new.nama_calon_customer);
    if source_ticket is not null then
      scope_branch := case sla_sales_private.closing_branch(new.cabang) when 'kendari' then 'Kendari' when 'raha' then 'Raha' end;
      if actor_role = 'sales' and not sla_sales_private.can_scope(scope_branch, new.sales_penanggung_jawab) then
        raise exception 'Prospek berada di luar tanggung jawab atau hak akses Anda.';
      end if;
      new.status_prospek := 'Closing / Deal';
      return new;
    end if;
  end if;
  if actor_role = 'sales' and target ~ 'closing|deal' and target <> previous then
    if previous = 'tanpa keterangan' and target = 'closing / deal' then
      scope_branch := case sla_sales_private.closing_branch(new.cabang) when 'kendari' then 'Kendari' when 'raha' then 'Raha' end;
      if scope_branch is not null and sla_sales_private.can_scope(scope_branch, new.sales_penanggung_jawab)
        and new.id_prospek = old.id_prospek and new.cabang is not distinct from old.cabang
        and new.no_wa is not distinct from old.no_wa
        and new.sales_penanggung_jawab is not distinct from old.sales_penanggung_jawab
        and new.tanggal_input is not distinct from old.tanggal_input
        and exists (
          select 1 from public.penjualan s
          where sla_sales_private.closing_branch(s.cabang) = sla_sales_private.closing_branch(old.cabang)
            and sla_sales_private.closing_phone(s.no_wa_pembeli) = sla_sales_private.closing_phone(old.no_wa)
            and sla_sales_private.expired_prospect_for_sale(s) = old.id_prospek
        ) then
        return new;
      end if;
    end if;
    raise exception 'Closing hanya otomatis setelah tiket terkait berstatus selesai / closing atau ada penjualan yang cocok.';
  end if;
  return new;
end $$;

-- Give personal charts their branch denominator without exposing other tickets.
create function sla_account_private.workspace_completed_ticket_totals(p_cabang text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  branch text := lower(btrim(p_cabang));
  totals jsonb;
begin
  if not sla_account_private.allowed() then
    raise sqlstate 'PT401' using message = 'Akun atau sesi sudah tidak aktif.';
  end if;
  if coalesce(sla_account_private.workspace_role(), '') not in ('teknisi', 'freelance')
    or not coalesce(branch = any(sla_account_private.workspace_branches()), false) then
    raise sqlstate 'PT403' using message = 'Ringkasan tiket berada di luar hak akses.';
  end if;
  select coalesce(jsonb_object_agg(monthly.period, monthly.total), '{}'::jsonb) into totals
  from (
    select to_char(t.waktu_selesai at time zone 'Asia/Makassar', 'YYYY-MM') as period, count(*) as total
    from public.tiket t
    where lower(coalesce(nullif(btrim(t.cabang), ''), 'Kendari')) = branch
      and lower(btrim(t.status)) = 'selesai' and t.waktu_selesai is not null
      and nullif(btrim(t.id_tiket), '') is not null and btrim(t.id_tiket) not like 'SLS-%'
    group by 1
  ) monthly;
  return totals;
end $$;

revoke all on function sla_account_private.workspace_completed_ticket_totals(text) from public, anon;
grant execute on function sla_account_private.workspace_completed_ticket_totals(text) to authenticated;

create function public.sla_workspace_completed_ticket_totals(p_cabang text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select sla_account_private.workspace_completed_ticket_totals(p_cabang)
$$;

revoke all on function public.sla_workspace_completed_ticket_totals(text) from public, anon;
grant execute on function public.sla_workspace_completed_ticket_totals(text) to authenticated;

notify pgrst, 'reload schema';
commit;
