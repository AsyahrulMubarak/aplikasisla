begin;
set local lock_timeout = '3s';

-- Preserve the phone formats accepted by the former browser matcher.
create function sla_sales_private.ticket_prospect_phone(p_value text)
returns text language sql immutable security invoker set search_path = '' as $$
  select sla_sales_private.closing_phone(
    regexp_replace(regexp_replace(regexp_replace(coalesce(p_value, ''), '[^0-9]', '', 'g'), '^0062', '62'), '^620', '62')
  )
$$;

create function sla_sales_private.follow_ticket_progress()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  branch_key text := sla_sales_private.closing_branch(new.cabang);
  scope_branch text;
  target_status text;
  actor_role text;
  phone_key text;
  ticket_name text;
  ticket_sales text[];
  prospect public.prospek%rowtype;
  messages jsonb;
begin
  target_status := case sla_sales_private.closing_name(new.status)
    when 'on progress' then 'On Progress'
    when 'pending' then 'Pending'
    when 'cancel' then 'Batal'
    when 'batal' then 'Batal'
  end;
  if target_status is null or branch_key not in ('kendari', 'raha') or new.waktu_lapor is null then return null; end if;

  -- Authenticated API writes also pass ticket RLS. Service writes arrive from
  -- the existing ticket workflows, which authorize the original actor.
  if current_setting('role', true) in ('authenticated', 'anon') then
    if auth.uid() is null or not sla_account_private.allowed()
      or not coalesce(branch_key = any(sla_account_private.workspace_branches()), false) then return null; end if;
    actor_role := coalesce(sla_account_private.workspace_role(), '');
    if actor_role in ('teknisi', 'freelance') then
      if not sla_account_private.work_role_member(new.teknisi) then return null; end if;
    elsif actor_role not in ('admin', 'admin_raha', 'manager') then
      return null;
    end if;
  end if;

  phone_key := sla_sales_private.ticket_prospect_phone(new.no_wa_klien);
  if phone_key !~ '^628[0-9]{7,12}$' then return null; end if;
  ticket_name := sla_sales_private.closing_name(new.klien_lokasi);
  ticket_sales := sla_sales_private.closing_sales(new.sales);

  -- The existing statement triggers serialize ticket and prospect writes.
  -- Prefer a unique exact name when several prospects share a phone number.
  with matches as (
    select p.id_prospek, p.status_prospek,
      dense_rank() over (order by (ticket_name <> '' and sla_sales_private.closing_name(p.nama_calon_customer) = ticket_name) desc) as preference
    from public.prospek p
    cross join lateral (select sla_sales_private.closing_sales(p.sales_penanggung_jawab) as members) team
    where sla_sales_private.closing_branch(p.cabang) = branch_key
      and sla_sales_private.closing_active(p.status_prospek)
      and sla_sales_private.ticket_prospect_phone(p.no_wa) = phone_key
      and p.tanggal_input <= new.waktu_lapor
      and (
        (cardinality(ticket_sales) > 0 and cardinality(team.members) > 0 and ticket_sales @> team.members)
        or (cardinality(ticket_sales) = 0 and ticket_name <> '' and sla_sales_private.closing_name(p.nama_calon_customer) = ticket_name)
      )
  ), chosen as (
    select min(id_prospek) as id_prospek, min(status_prospek) as previous_status
    from matches where preference = 1
    having count(*) = 1
  )
  update public.prospek p set status_prospek = target_status
  from chosen c
  where p.id_prospek = c.id_prospek and p.status_prospek = c.previous_status
    and sla_sales_private.closing_name(p.status_prospek) <> sla_sales_private.closing_name(target_status)
  returning p.* into prospect;
  if not found or prospect.status_prospek is distinct from target_status then return null; end if;

  select jsonb_agg(jsonb_build_object(
    'phone', recipient.phone,
    'message', format('⚠️ *UPDATE PROSPEK OTOMATIS*%sProspek *%s* kini berstatus *%s*, mengikuti tiket *%s*.%sSilakan lihat perkembangannya pada aplikasi SLA.',
      E'\n\n', left(prospect.nama_calon_customer, 200), target_status, new.id_tiket, E'\n\n')
  )) into messages
  from (
    select distinct sla_sales_private.ticket_prospect_phone(u.no_wa) as phone
    from public.users u
    where u.account_active and lower(btrim(u.role)) = 'sales'
      and sla_sales_private.closing_sales(prospect.sales_penanggung_jawab)
        && array[sla_sales_private.closing_name(u.nama_asli), sla_sales_private.closing_name(u.username)]
      and sla_sales_private.ticket_prospect_phone(u.no_wa) ~ '^628[0-9]{7,12}$'
    order by phone
    limit 50
  ) recipient;
  if messages is not null then
    scope_branch := case branch_key when 'raha' then 'Raha' else 'Kendari' end;
    perform public.sla_ops_enqueue(
      format('ticket-prospect-status:%s:%s:%s', md5(new.id_tiket), new.versi_workflow, md5(prospect.id_prospek)),
      scope_branch, messages, 'prospect_ticket_status', null,
      jsonb_build_object('table', 'tiket', 'id', new.id_tiket, 'expected', jsonb_build_object('status', new.status))
    );
  end if;
  return null;
end $$;

revoke all on function sla_sales_private.ticket_prospect_phone(text), sla_sales_private.follow_ticket_progress()
  from public, anon, authenticated, service_role;

create trigger sla_sales_follow_ticket_progress
  after update of status on public.tiket
  for each row when (old.status is distinct from new.status)
  execute function sla_sales_private.follow_ticket_progress();

commit;
