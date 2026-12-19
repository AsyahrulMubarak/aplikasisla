begin;
set local lock_timeout = '3s';

-- Compute the references to visible tickets once per warranty query. Ticket
-- RLS still limits the references to the selected role and its branch.
alter policy sla_work_role_warranty_read on public.garansi
  using (
    (select sla_account_private.current_work_role()) = ''
    or (
      sla_account_private.work_role_branch(cabang)
      and (
        (select sla_account_private.current_work_role()) = 'sales'
        or (coalesce(garansi.cabang, 'Kendari'), garansi.referensi_tiket_nota) in (
          select coalesce(t.cabang, 'Kendari'), refs.reference
          from public.tiket t
          cross join lateral (values (t.id_tiket), (nullif(btrim(t.no_transaksi), ''))) refs(reference)
          where refs.reference is not null
        )
      )
    )
  );

commit;
