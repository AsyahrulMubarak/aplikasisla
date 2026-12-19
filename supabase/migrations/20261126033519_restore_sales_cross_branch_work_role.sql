begin;
set local lock_timeout = '3s';

-- Match the existing Sales workspace scope using the selected session role.
-- Technician sessions still use the employee's configured branch access.
create or replace function sla_account_private.work_role_branch(p_branch text)
returns boolean language sql stable security definer set search_path = '' as $$
  select lower(coalesce(p_branch, 'Kendari')) in ('kendari', 'raha') and (
    (select sla_account_private.current_work_role()) = 'sales' or exists (
      select 1 from public.users u where u.auth_id = auth.uid()
        and lower(btrim(coalesce(nullif(u.hak_akses_cabang, ''), u.cabang, '')))
          in ('semua', lower(coalesce(p_branch, 'Kendari')))
    )
  )
$$;

commit;
