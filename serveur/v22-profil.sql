-- ============================================================================
-- MES HEURES v22 : informations obligatoires du profil (nom, prénom, téléphone, n° d'intérimaire, agence)
-- À lancer APRÈS serveur/admin.sql (déjà fait le 8 décembre 2026).
-- Supabase → SQL Editor → coller TOUT ce fichier → Run.
-- Additif : ajoute 3 colonnes au registre existant et des fonctions. Ne supprime ni ne modifie aucune donnée,
-- aucun compte, aucune heure. Une seule transaction : à la moindre erreur, rien n'est appliqué.
-- Retour arrière : serveur/v22-retour-arriere.sql
-- ============================================================================
begin;

do $$
begin
  if to_regclass('public.user_registry') is null or to_regclass('public.user_data') is null or to_regclass('public.admins') is null then
    raise exception 'ARRÊT : le centre d''administration (admin.sql) n''est pas installé sur cette base. Rien n''a été modifié.';
  end if;
  if to_regprocedure('public._require_admin()') is null or to_regprocedure('public._flag(text)') is null then
    raise exception 'ARRÊT : fonctions du centre d''administration introuvables. Rien n''a été modifié.';
  end if;
end $$;

-- 0. Sauvegarde du registre avant la modification (inaccessible depuis l'application).
create table if not exists public.sauvegarde_user_registry_v22 as select * from public.user_registry;
alter table public.sauvegarde_user_registry_v22 enable row level security;
revoke all on table public.sauvegarde_user_registry_v22 from anon, authenticated;

-- 1. Nouvelles colonnes du registre (vides pour les comptes existants : complétées à la prochaine ouverture).
alter table public.user_registry add column if not exists interim_number text;
alter table public.user_registry add column if not exists agency_name text;
alter table public.user_registry add column if not exists profile_completed_at timestamptz;

-- 2. Inscription : recopie dans le registre les informations saisies sur le formulaire d'inscription.
create or replace function public._on_new_user() returns trigger
language plpgsql security definer set search_path = public, auth as $$
declare m jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
begin
  if not public._flag('inscription') or coalesce((select maintenance from public.app_config where id = 1), false) then
    raise exception 'INSCRIPTIONS_SUSPENDUES';
  end if;
  begin
    insert into public.user_registry (user_id, email, created_at, referral_code, first_name, last_name, phone, interim_number, agency, agency_name)
      values (new.id, new.email, coalesce(new.created_at, now()), public._new_code(),
        left(nullif(trim(m ->> 'first_name'), ''), 60), left(nullif(trim(m ->> 'last_name'), ''), 60), left(nullif(trim(m ->> 'phone'), ''), 25),
        left(nullif(trim(m ->> 'interim_number'), ''), 30),
        case when m ->> 'agency' in ('accesud', 'adecco', 'manpower', 'autre') then m ->> 'agency' end,
        case when m ->> 'agency' = 'autre' then left(nullif(trim(m ->> 'agency_name'), ''), 60) end)
      on conflict (user_id) do nothing;
  exception when others then null; -- le registre ne doit jamais empêcher une inscription autorisée
  end;
  return new;
end $$;

-- 3. Enregistrement du profil par l'utilisateur lui-même (uniquement SA ligne), avec contrôle des champs obligatoires.
create or replace function public.update_my_profile(p_first text, p_last text, p_phone text, p_interim text, p_agency text, p_agency_name text default null)
returns jsonb language plpgsql security definer set search_path = public, auth as $$
declare uid uuid := auth.uid(); f text := trim(p_first); l text := trim(p_last); ph text := trim(p_phone); i text := trim(p_interim);
  a text := lower(trim(p_agency)); an text := nullif(trim(p_agency_name), ''); digits text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
begin
  if uid is null then raise exception 'NON_CONNECTE'; end if;
  if coalesce(f, '') = '' or length(f) > 60 then raise exception 'CHAMP_INVALIDE:prenom'; end if;
  if coalesce(l, '') = '' or length(l) > 60 then raise exception 'CHAMP_INVALIDE:nom'; end if;
  if coalesce(ph, '') = '' or length(ph) > 25 or length(digits) < 9 or length(digits) > 15 or ph !~ '^\+?[0-9 .()-]+$' then raise exception 'CHAMP_INVALIDE:telephone'; end if;
  if coalesce(i, '') = '' or length(i) > 30 then raise exception 'CHAMP_INVALIDE:interimaire'; end if;
  if a is null or a not in ('accesud', 'adecco', 'manpower', 'autre') then raise exception 'CHAMP_INVALIDE:agence'; end if;
  if a = 'autre' and (an is null or length(an) < 2 or length(an) > 60) then raise exception 'CHAMP_INVALIDE:nom_agence'; end if;
  insert into public.user_registry (user_id, email, created_at, referral_code)
    select uid, u.email, coalesce(u.created_at, now()), public._new_code() from auth.users u where u.id = uid
    on conflict (user_id) do nothing;
  update public.user_registry set first_name = f, last_name = l, phone = ph, interim_number = i, agency = a,
    agency_name = case when a = 'autre' then an end, profile_completed_at = coalesce(profile_completed_at, now())
    where user_id = uid;
  return jsonb_build_object('ok', true, 'completed_at', (select profile_completed_at from public.user_registry where user_id = uid));
end $$;

-- 4. Registre administrateur : nouvelles colonnes affichées, recherche et filtre « profil incomplet ».
create or replace function public.admin_users(p_search text default '', p_filter text default 'tous', p_sort text default 'created_at', p_dir text default 'desc', p_page int default 1, p_size int default 25)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t date := (now() at time zone 'Europe/Paris')::date; q text := '%' || coalesce(p_search, '') || '%';
  srt text := case when p_sort in ('created_at', 'last_seen_at', 'last_active_at', 'last_name', 'first_name', 'email', 'status', 'interim_number', 'agency') then p_sort else 'created_at' end;
  dir text := case when lower(p_dir) = 'asc' then 'asc' else 'desc' end; res jsonb;
begin
  perform public._require_admin();
  execute format($q$
    with base as (
      select r.user_id, r.email, r.first_name, r.last_name, r.phone, r.interim_number, r.agency, r.agency_name, r.profile_completed_at,
             r.created_at, r.status, r.last_seen_at, r.last_login_at, r.last_active_at,
             r.app_version, r.device_type, r.os_version, r.referral_code, r.referred_by_code,
             (select count(*) from public.user_registry x where x.referred_by = r.user_id) as referrals
      from public.user_registry r
      where (r.first_name ilike $1 or r.last_name ilike $1 or r.email ilike $1 or r.phone ilike $1 or r.interim_number ilike $1
             or r.agency ilike $1 or r.agency_name ilike $1 or coalesce($1, '%%') = '%%%%'
             or (length(regexp_replace($1, '\D', '', 'g')) >= 2 and regexp_replace(coalesce(r.phone, ''), '\D', '', 'g') like '%%' || regexp_replace($1, '\D', '', 'g') || '%%'))
        and case $2
          when 'actifs' then r.status = 'actif'
          when 'suspendus' then r.status = 'suspendu'
          when 'actifs7' then exists (select 1 from public.activity_days a where a.user_id = r.user_id and a.day > $3 - 7 and a.edits > 0)
          when 'inactifs30' then not exists (select 1 from public.activity_days a where a.user_id = r.user_id and a.day > $3 - 30 and a.edits > 0)
          when 'parraines' then r.referred_by is not null
          when 'nouveaux' then (r.created_at at time zone 'Europe/Paris')::date > $3 - 7
          when 'incomplets' then r.profile_completed_at is null
          else true end)
    select jsonb_build_object('total', (select count(*) from base),
      'rows', coalesce((select jsonb_agg(b) from (select * from base order by %I %s nulls last limit $4 offset $5) b), '[]'::jsonb))
  $q$, srt, dir) into res using q, coalesce(p_filter, 'tous'), t, least(greatest(p_size, 1), 200), (greatest(p_page, 1) - 1) * least(greatest(p_size, 1), 200);
  return res;
end $$;

-- 5. Droits : seul un utilisateur connecté peut enregistrer SON profil.
revoke all on function public.update_my_profile(text, text, text, text, text, text) from public, anon;
grant execute on function public.update_my_profile(text, text, text, text, text, text) to authenticated;
revoke all on function public._on_new_user() from public, anon;
revoke all on function public.admin_users(text, text, text, text, int, int) from public, anon;
grant execute on function public.admin_users(text, text, text, text, int, int) to authenticated;

commit;

-- Vérification : 3 nombres attendus (comptes, comptes sauvegardés, profils déjà complets = 0 au premier lancement).
select (select count(*) from public.user_registry) as comptes_dans_le_registre,
       (select count(*) from public.sauvegarde_user_registry_v22) as comptes_sauvegardes,
       (select count(*) from public.user_registry where profile_completed_at is not null) as profils_complets;
