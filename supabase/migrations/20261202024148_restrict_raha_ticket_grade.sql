-- Keep ticket and contribution access while restricting grade decisions.
do $migration$
declare
  definition text := pg_get_functiondef('public.sla_penilaian_tiket(uuid,text,text,integer,jsonb)'::regprocedure);
  anchor constant text := $source$  managing:=actor_role in ('admin','admin_raha','manager','direktur');$source$;
begin
  if length(definition) - length(replace(definition, anchor, '')) <> length(anchor) then
    raise exception 'Definisi hak penilaian tiket berubah.';
  end if;

  execute replace(definition, anchor, anchor || $rule$
  if (actor_role='admin_raha' or (actor_role='admin' and access='raha'))
    and p_action in ('proposeGrade','approveGrade','rejectGrade','postAchievement') then
    raise exception 'Admin Raha tidak dapat mengisi atau mengesahkan grade tiket.' using errcode='42501';
  end if;$rule$);
end
$migration$;

notify pgrst, 'reload schema';
