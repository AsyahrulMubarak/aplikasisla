-- Resolve a direct sale to one prospect. An active prospect or another expired
-- prospect with the same contact and sales team makes the match ambiguous.
create function sla_sales_private.expired_prospect_for_sale(sale public.penjualan)
returns text language sql stable security invoker set search_path='' as $$
  select min(p.id_prospek)
  from public.prospek p
  where sla_sales_private.closing_branch(sale.cabang) in ('kendari', 'raha')
    and sla_sales_private.closing_branch(p.cabang)=sla_sales_private.closing_branch(sale.cabang)
    and sla_sales_private.closing_phone(sale.no_wa_pembeli) ~ '^628[0-9]{7,12}$'
    and sla_sales_private.closing_phone(p.no_wa)=sla_sales_private.closing_phone(sale.no_wa_pembeli)
    and cardinality(sla_sales_private.closing_sales(sale.sales))>0
    and sla_sales_private.closing_sales(p.sales_penanggung_jawab)=sla_sales_private.closing_sales(sale.sales)
    and p.tanggal_input<=sale.waktu_lapor
    and (sla_sales_private.closing_active(p.status_prospek)
      or sla_sales_private.closing_name(p.status_prospek)='tanpa keterangan')
  having count(*)=1 and bool_and(sla_sales_private.closing_name(p.status_prospek)='tanpa keterangan');
$$;

revoke all on function sla_sales_private.expired_prospect_for_sale(public.penjualan) from public, anon;
grant execute on function sla_sales_private.expired_prospect_for_sale(public.penjualan) to authenticated, service_role;

create or replace function sla_sales_private.guard_closing()
returns trigger language plpgsql security invoker set search_path='' as $$
declare
  actor_role text;
  previous text:='';
  target text:=sla_sales_private.closing_name(new.status_prospek);
  source_ticket text;
  scope_branch text;
begin
  if auth.uid() is not null then
    select lower(btrim(role)) into actor_role from public.users where auth_id=auth.uid();
  end if;
  if tg_op='UPDATE' then
    previous:=sla_sales_private.closing_name(old.status_prospek);
    if actor_role='sales' and previous~'closing|deal' and target<>previous then
      raise exception 'Closing mengikuti status tiket dan tidak dapat diubah manual oleh sales.';
    end if;
  end if;
  if sla_sales_private.closing_active(new.status_prospek) or target~'closing|deal' then
    source_ticket:=sla_sales_private.completed_ticket_for_prospect(new.cabang,new.no_wa,new.sales_penanggung_jawab,new.nama_calon_customer);
    if source_ticket is not null then
      scope_branch:=case sla_sales_private.closing_branch(new.cabang) when 'kendari' then 'Kendari' when 'raha' then 'Raha' end;
      if actor_role='sales' and not sla_sales_private.can_scope(scope_branch,new.sales_penanggung_jawab) then
        raise exception 'Prospek berada di luar tanggung jawab atau hak akses Anda.';
      end if;
      new.status_prospek:='Closing / Deal';
      return new;
    end if;
  end if;
  if actor_role='sales' and target~'closing|deal' and target<>previous then
    if previous='tanpa keterangan' and target='closing / deal' then
      scope_branch:=case sla_sales_private.closing_branch(new.cabang) when 'kendari' then 'Kendari' when 'raha' then 'Raha' end;
      if scope_branch is not null and sla_sales_private.can_scope(scope_branch,new.sales_penanggung_jawab)
        and new.id_prospek=old.id_prospek and new.cabang is not distinct from old.cabang
        and new.no_wa is not distinct from old.no_wa
        and new.sales_penanggung_jawab is not distinct from old.sales_penanggung_jawab
        and new.tanggal_input is not distinct from old.tanggal_input
        and exists (
          select 1 from public.penjualan s
          where sla_sales_private.closing_branch(s.cabang)=sla_sales_private.closing_branch(old.cabang)
            and sla_sales_private.closing_phone(s.no_wa_pembeli)=sla_sales_private.closing_phone(old.no_wa)
            and sla_sales_private.expired_prospect_for_sale(s)=old.id_prospek
        ) then
        return new;
      end if;
    end if;
    raise exception 'Closing hanya otomatis setelah tiket terkait berstatus selesai / closing atau ada penjualan yang cocok.';
  end if;
  return new;
end;
$$;

create function sla_sales_private.close_expired_prospect_from_sale()
returns trigger language plpgsql security invoker set search_path='' as $$
declare
  scope_branch text:=case sla_sales_private.closing_branch(new.cabang) when 'kendari' then 'Kendari' when 'raha' then 'Raha' end;
begin
  if scope_branch is null or (auth.uid() is not null and not sla_sales_private.can_scope(scope_branch,new.sales)) then
    return null;
  end if;
  update public.prospek p
  set status_prospek='Closing / Deal'
  where p.id_prospek=sla_sales_private.expired_prospect_for_sale(new)
    and sla_sales_private.closing_name(p.status_prospek)='tanpa keterangan';
  return null;
end;
$$;

revoke all on function sla_sales_private.close_expired_prospect_from_sale() from public, anon, authenticated, service_role;

-- Follow the same write order as the ticket and prospect triggers.
create trigger sla_000_closing_write_order before insert on public.penjualan
for each statement execute function sla_sales_private.lock_prospect_closing_writes();

create trigger sla_sales_close_expired_prospect after insert on public.penjualan
for each row execute function sla_sales_private.close_expired_prospect_from_sale();

-- Check the expected prospect state in the UPDATE so the statement trigger
-- takes the shared closing lock before the expiry job locks the prospect row.
create or replace function public.sla_ops_expire_prospect(p_id text,p_branch text,p_expected jsonb,p_key text,p_messages jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
  update public.prospek p set status_prospek='Tanpa Keterangan'
  where p.id_prospek=p_id and coalesce(p.cabang,'Kendari')=p_branch
    and to_jsonb(p) @> p_expected;
  if not found then return '[]'::jsonb; end if;
  return public.sla_ops_enqueue(p_key,p_branch,p_messages,'prospect_expired',null,
    jsonb_build_object('table','prospek','id',p_id,'expected',p_expected||jsonb_build_object('status_prospek','Tanpa Keterangan')));
end;
$$;
