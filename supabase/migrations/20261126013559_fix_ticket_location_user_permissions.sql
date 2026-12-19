-- The location guard runs as the ticket writer, who has column-level directory access.
create or replace function public.sla_jaga_lokasi_pemasangan()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  changed boolean;
  starting boolean;
  actor_role text;
  branch_access text;
begin
  changed := case when tg_op = 'INSERT' then
    new.lokasi_pemasangan_latitude is not null or new.lokasi_pemasangan_longitude is not null
  else
    new.lokasi_pemasangan_latitude is distinct from old.lokasi_pemasangan_latitude
    or new.lokasi_pemasangan_longitude is distinct from old.lokasi_pemasangan_longitude
  end;
  starting := lower(btrim(new.status)) = 'on progress' and new.lokasi_pemasangan_latitude is not null
    and case when tg_op = 'INSERT' then true else lower(btrim(old.status)) is distinct from 'on progress' end;

  if current_user not in ('postgres', 'service_role') then
    if (tg_op = 'INSERT' and new.verifikasi_lokasi_mulai is not null)
      or (tg_op = 'UPDATE' and new.verifikasi_lokasi_mulai is distinct from old.verifikasi_lokasi_mulai) then
      raise exception 'Bukti lokasi hanya dapat dicatat oleh layanan tiket.';
    end if;

    if changed or starting then
      select coalesce(lower(u.role), ''), lower(coalesce(nullif(btrim(u.hak_akses_cabang), ''), u.cabang, ''))
        into strict actor_role, branch_access
        from public.users u where u.auth_id = auth.uid();

      if changed and actor_role not in ('admin', 'admin_raha', 'manager', 'direktur') then
        raise exception 'Koordinat pemasangan hanya dapat diatur admin atau manajemen.';
      end if;
      if branch_access not in ('kendari', 'raha', 'semua')
        or (branch_access <> 'semua' and (branch_access <> lower(coalesce(new.cabang, 'Kendari'))
          or (tg_op = 'UPDATE' and branch_access <> lower(coalesce(old.cabang, 'Kendari'))))) then
        raise exception 'Cabang tiket di luar hak akses.';
      end if;
      if starting and actor_role not in ('admin', 'admin_raha', 'manager', 'direktur') then
        raise exception 'Gunakan pemeriksaan lokasi untuk beralih ke On Progress dalam radius 100 meter.';
      end if;
    end if;
  end if;

  if changed then new.verifikasi_lokasi_mulai := null; end if;
  return new;
end $$;
