begin;
set local lock_timeout = '3s';

-- Retire submission and approval without deleting the historical records.
-- kontak_pengajuan_tiket() is still used by sla_identitas_kepala_teknisi_tiket().
drop function if exists public.sla_pengajuan_tiket_banyak(uuid,text,uuid,jsonb);
drop function if exists public.sla_pengajuan_tiket(uuid,text,text,uuid,jsonb);
drop function if exists sla_account_private.nama_usulan_tiket(jsonb,boolean);
revoke all on sla_account_private.pengajuan_tiket from service_role;
drop policy if exists pengajuan_tiket_server on sla_account_private.pengajuan_tiket;
-- Batch submissions were enabled separately on some installations.
do $$
begin
  if to_regclass('sla_account_private.pengajuan_tiket_kelompok') is not null then
    revoke all on sla_account_private.pengajuan_tiket_kelompok from service_role;
  end if;
end $$;

update public.sla_ops_outbox set state = 'obsolete'
where kind = 'pengajuan_tiket' and state = 'pending';

-- Only new Kendari tickets. The current session, active work role and the
-- designated staff profile are verified by is_kepala_teknisi().
alter policy sla_work_role_ticket_insert on public.tiket with check (
  (select sla_account_private.workspace_role()) in ('admin', 'admin_raha', 'manager')
  or (
    (select sla_account_private.is_kepala_teknisi())
    and cabang = 'Kendari' and id_tiket ~ '^TKT-[0-9]+$'
    and status = 'Menunggu' and waktu_selesai is null and waktu_respon is null
    and status_pembayaran is distinct from 'Lunas' and tanggal_lunas is null
    and coalesce(bobot_poin, 0) = 0 and coalesce(poin_performa, 0) = 0
    and coalesce(veto_admin, 'Tidak') = 'Tidak' and penilaian_teknisi is null
  )
);

-- The head cannot use the admin WhatsApp relay. Reuse the existing
-- notifications for the saved ticket, never the old admin approval prompt.
alter function sla_account_private.notif_klien_pengajuan(public.tiket,uuid,text)
  rename to notif_klien_tiket_kepala;

create function sla_account_private.notif_tiket_baru_kepala()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  actor text;
  event_id uuid := gen_random_uuid();
begin
  if sla_account_private.is_kepala_teknisi() is not true then return new; end if;
  select username into strict actor from public.users where auth_id = auth.uid();
  if coalesce(new.teknisi, '') not in ('', 'Belum Ditugaskan') then
    perform sla_account_private.kepala_notif_penugasan(new, null, event_id, actor);
  end if;
  perform sla_account_private.notif_klien_tiket_kepala(new, event_id, actor);
  return new;
end $$;
revoke all on function sla_account_private.notif_tiket_baru_kepala() from public, anon, authenticated, service_role;
create trigger sla_notif_tiket_baru_kepala after insert on public.tiket
  for each row when (current_user = 'authenticated' and new.cabang = 'Kendari')
  execute function sla_account_private.notif_tiket_baru_kepala();

-- Allow an installation point at intake only. Keep updates and GPS proof restricted.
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

      if changed and actor_role not in ('admin', 'admin_raha', 'manager', 'direktur')
        and not (tg_op = 'INSERT' and new.cabang is not distinct from 'Kendari'
          and sla_account_private.is_kepala_teknisi() is true) then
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

notify pgrst, 'reload schema';
commit;
