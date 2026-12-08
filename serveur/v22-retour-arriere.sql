-- ============================================================================
-- MES HEURES v22 : RETOUR ARRIÈRE de serveur/v22-profil.sql
-- Remet les fonctions d'avant (inscription et registre administrateur) et retire update_my_profile.
-- Garde les 3 colonnes ajoutées et leur contenu (aucune donnée supprimée) : l'application v21 les ignore.
-- Une seule transaction.
-- ============================================================================
begin;

create or replace function public._on_new_user() returns trigger
language plpgsql security definer set search_path = public, auth as $$
begin
  if not public._flag('inscription') or coalesce((select maintenance from public.app_config where id = 1), false) then
    raise exception 'INSCRIPTIONS_SUSPENDUES';
  end if;
  begin
    insert into public.user_registry (user_id, email, created_at, referral_code)
      values (new.id, new.email, coalesce(new.created_at, now()), public._new_code())
      on conflict (user_id) do nothing;
  exception when others then null;
  end;
  return new;
end $$;

drop function if exists public.update_my_profile(text, text, text, text, text, text);

create or replace function public.admin_users(p_search text default '', p_filter text default 'tous', p_sort text default 'created_at', p_dir text default 'desc', p_page int default 1, p_size int default 25)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t date := (now() at time zone 'Europe/Paris')::date; q text := '%' || coalesce(p_search, '') || '%';
  srt text := case when p_sort in ('created_at', 'last_seen_at', 'last_active_at', 'last_name', 'first_name', 'email', 'status') then p_sort else 'created_at' end;
  dir text := case when lower(p_dir) = 'asc' then 'asc' else 'desc' end; res jsonb;
begin
  perform public._require_admin();
  execute format($q$
    with base as (
      select r.user_id, r.email, r.first_name, r.last_name, r.phone, r.created_at, r.status, r.last_seen_at, r.last_login_at, r.last_active_at,
             r.agency, r.app_version, r.device_type, r.os_version, r.referral_code, r.referred_by_code,
             (select count(*) from public.user_registry x where x.referred_by = r.user_id) as referrals
      from public.user_registry r
      where (r.first_name ilike $1 or r.last_name ilike $1 or r.email ilike $1 or r.phone ilike $1 or coalesce($1, '%%') = '%%%%'
             or (length(regexp_replace($1, '\D', '', 'g')) >= 2 and regexp_replace(coalesce(r.phone, ''), '\D', '', 'g') like '%%' || regexp_replace($1, '\D', '', 'g') || '%%'))
        and case $2
          when 'actifs' then r.status = 'actif'
          when 'suspendus' then r.status = 'suspendu'
          when 'actifs7' then exists (select 1 from public.activity_days a where a.user_id = r.user_id and a.day > $3 - 7 and a.edits > 0)
          when 'inactifs30' then not exists (select 1 from public.activity_days a where a.user_id = r.user_id and a.day > $3 - 30 and a.edits > 0)
          when 'parraines' then r.referred_by is not null
          when 'nouveaux' then (r.created_at at time zone 'Europe/Paris')::date > $3 - 7
          else true end)
    select jsonb_build_object('total', (select count(*) from base),
      'rows', coalesce((select jsonb_agg(b) from (select * from base order by %I %s nulls last limit $4 offset $5) b), '[]'::jsonb))
  $q$, srt, dir) into res using q, coalesce(p_filter, 'tous'), t, least(greatest(p_size, 1), 200), (greatest(p_page, 1) - 1) * least(greatest(p_size, 1), 200);
  return res;
end $$;

commit;
