-- ============================================================================
-- MES HEURES : centre d'administration (migration du 8 décembre 2026)
-- Supabase → SQL Editor → coller TOUT ce fichier → Run.
-- Additive : ne supprime ni ne modifie aucune donnée ni aucun identifiant existant.
-- Peut être relancé sans risque. Retour arrière : serveur/admin-retour-arriere.sql
-- TOUT LE SCRIPT EST UNE SEULE TRANSACTION : à la moindre erreur (ou si une vérification échoue),
-- rien n'est appliqué et la base reste exactement comme avant.
-- ============================================================================
begin;

-- Vérifications préalables : on s'arrête AVANT toute modification si la base n'est pas celle attendue.
do $$
declare inconnues text;
begin
  if to_regclass('public.user_data') is null then
    raise exception 'ARRÊT : table public.user_data introuvable. Ce n''est pas la base de MES HEURES. Rien n''a été modifié.';
  end if;
  if (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'user_data'
      and (column_name, data_type) in (('user_id', 'uuid'), ('state', 'jsonb'), ('updated_at', 'timestamp with time zone'))) <> 3 then
    raise exception 'ARRÊT : la table user_data n''a pas la structure attendue (user_id, state, updated_at). Rien n''a été modifié.';
  end if;
  if to_regclass('auth.users') is null or to_regclass('auth.mfa_factors') is null then
    raise exception 'ARRÊT : tables de connexion Supabase introuvables. Rien n''a été modifié.';
  end if;
  select string_agg(tablename, ', ') into inconnues from pg_tables where schemaname = 'public' and tablename not in
    ('user_data', 'sauvegarde_user_data_20261208', 'sauvegarde_user_registry_v22', 'admins', 'app_config', 'admin_log', 'user_registry', 'stats_comptes_supprimes', 'activity_days', 'link_visits', 'share_events');
  if inconnues is not null then
    raise exception 'ARRÊT : la base contient des tables non prévues (%). Envoyez ce message avant d''aller plus loin. Rien n''a été modifié.', inconnues;
  end if;
end $$;

-- 0. Sauvegarde des données des utilisateurs avant la migration (inaccessible depuis l'application).
create table if not exists public.sauvegarde_user_data_20261208 as select * from public.user_data;
alter table public.sauvegarde_user_data_20261208 enable row level security;
revoke all on table public.sauvegarde_user_data_20261208 from anon, authenticated;

-- 1. Administrateurs (liste fermée, modifiable uniquement depuis le SQL Editor).
create table if not exists public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.admins enable row level security;
revoke all on table public.admins from anon, authenticated;

-- Administrateur = inscrit dans « admins » ET, s'il a activé la double authentification, connecté avec (aal2).
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select exists (select 1 from public.admins a where a.user_id = auth.uid())
     and (not exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status = 'verified')
          or coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2');
$$;

-- 2. Configuration centrale : arrêt général, message, interrupteurs (lisible par tous, modifiable par les admins).
create table if not exists public.app_config (
  id int primary key default 1 check (id = 1),
  maintenance boolean not null default false,
  message text not null default 'MES HEURES est temporairement indisponible pour une opération de maintenance. Vos données sont conservées. Nous vous informerons dès le rétablissement du service.',
  eta timestamptz,
  flags jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by text
);
insert into public.app_config (id) values (1) on conflict (id) do nothing;
-- Contact du responsable affiché dans la page Confidentialité (saisi dans le centre d'administration).
alter table public.app_config add column if not exists contact text;
alter table public.app_config enable row level security;
revoke all on table public.app_config from anon, authenticated;
grant select on table public.app_config to anon, authenticated;
drop policy if exists "lire la configuration" on public.app_config;
create policy "lire la configuration" on public.app_config for select to anon, authenticated using (true);

-- Une fonctionnalité absente de « flags » est active.
create or replace function public._flag(k text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select (flags ->> k)::boolean from public.app_config where id = 1), true);
$$;

-- 3. Journal d'administration (lecture par les admins uniquement, écriture par les fonctions serveur).
create table if not exists public.admin_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  admin_id uuid,
  admin_email text,
  action text not null,
  details jsonb not null default '{}'::jsonb
);
alter table public.admin_log enable row level security;
revoke all on table public.admin_log from anon, authenticated;

create or replace function public._log(p_action text, p_details jsonb) returns void
language sql security definer set search_path = public, auth as $$
  insert into public.admin_log (admin_id, admin_email, action, details)
  values (auth.uid(), (select email from auth.users where id = auth.uid()), p_action, coalesce(p_details, '{}'::jsonb));
$$;

-- 4. Registre des utilisateurs (une ligne par compte, même identifiant que le compte).
create table if not exists public.user_registry (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text,
  first_name text,
  last_name text,
  phone text,
  created_at timestamptz not null default now(),
  status text not null default 'actif' check (status in ('actif', 'suspendu')),
  first_seen_at timestamptz,
  last_seen_at timestamptz,
  last_login_at timestamptz,
  last_active_at timestamptz,
  agency text,
  app_version text,
  device_type text,
  os_version text,
  referral_code text unique,
  referred_by uuid references auth.users (id) on delete set null,
  referred_by_code text,
  referred_at timestamptz
);
alter table public.user_registry enable row level security;
revoke all on table public.user_registry from anon, authenticated;

create or replace function public._new_code() returns text
language plpgsql volatile security definer set search_path = public as $$
declare c text;
begin
  loop
    c := upper(translate(substr(md5(random()::text || clock_timestamp()::text), 1, 6), '01', 'XY'));
    exit when not exists (select 1 from public.user_registry where referral_code = c);
  end loop;
  return c;
end $$;

-- Comptes déjà créés : ajoutés au registre avec leur identifiant et leur date d'inscription d'origine.
insert into public.user_registry (user_id, email, created_at)
  select id, email, coalesce(created_at, now()) from auth.users on conflict (user_id) do nothing;
update public.user_registry set referral_code = public._new_code() where referral_code is null;

-- Statistique anonyme des comptes supprimés (un compteur par mois, aucune donnée personnelle).
create table if not exists public.stats_comptes_supprimes (mois date primary key, nombre int not null default 0);
alter table public.stats_comptes_supprimes enable row level security;
revoke all on table public.stats_comptes_supprimes from anon, authenticated;
create or replace function public._count_deleted() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.stats_comptes_supprimes (mois, nombre) values (date_trunc('month', now())::date, 1)
    on conflict (mois) do update set nombre = public.stats_comptes_supprimes.nombre + 1;
  return old;
end $$;
drop trigger if exists compter_suppression on public.user_registry;
create trigger compter_suppression after delete on public.user_registry for each row execute function public._count_deleted();

-- Nouvelle inscription : bloquée côté serveur si les inscriptions sont coupées ; sinon ajout au registre.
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
  exception when others then null; -- le registre ne doit jamais empêcher une inscription autorisée
  end;
  return new;
end $$;
drop trigger if exists mes_heures_nouvel_utilisateur on auth.users;
create trigger mes_heures_nouvel_utilisateur after insert on auth.users for each row execute function public._on_new_user();

-- 5. Activité réelle : une ligne par compte et par jour (ouvertures et enregistrements).
create table if not exists public.activity_days (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  opens int not null default 0,
  edits int not null default 0,
  primary key (user_id, day)
);
alter table public.activity_days enable row level security;
revoke all on table public.activity_days from anon, authenticated;

-- 6. Diffusion : visites par lien personnel (visiteur = numéro aléatoire, aucune donnée personnelle) et partages.
create table if not exists public.link_visits (
  code text not null,
  visitor text not null,
  first_at timestamptz not null default now(),
  primary key (code, visitor)
);
alter table public.link_visits enable row level security;
revoke all on table public.link_visits from anon, authenticated;
create table if not exists public.share_events (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users (id) on delete cascade,
  at timestamptz not null default now(),
  channel text
);
alter table public.share_events enable row level security;
revoke all on table public.share_events from anon, authenticated;

-- 7. Écritures des données horaires : bloquées côté serveur pendant un arrêt général, si la synchronisation
--    ou la connexion est coupée, ou si le compte est suspendu. La lecture de ses propres données reste permise.
create or replace function public.can_write_data() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select public.is_admin() or (
    not coalesce((select maintenance from public.app_config where id = 1), false)
    and public._flag('synchronisation') and public._flag('connexion')
    and coalesce((select status from public.user_registry where user_id = auth.uid()), 'actif') = 'actif');
$$;
drop policy if exists "creer ses donnees" on public.user_data;
drop policy if exists "modifier ses donnees" on public.user_data;
drop policy if exists "supprimer ses donnees" on public.user_data;
create policy "creer ses donnees" on public.user_data for insert to authenticated with check (user_id = auth.uid() and public.can_write_data());
create policy "modifier ses donnees" on public.user_data for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid() and public.can_write_data());
create policy "supprimer ses donnees" on public.user_data for delete to authenticated using (user_id = auth.uid() and public.can_write_data());

-- ============================================================================
-- Fonctions appelées par l'application (chaque utilisateur ne touche qu'à SA ligne)
-- ============================================================================
-- Activité : p_kind = open | login | signup | edit. Renvoie le statut du compte et le lien personnel.
create or replace function public.track_activity(p_kind text, p_device text default null, p_os text default null, p_version text default null, p_agency text default null, p_ref text default null)
returns jsonb language plpgsql security definer set search_path = public, auth as $$
declare uid uuid := auth.uid(); r public.user_registry; owner uuid; today date := (now() at time zone 'Europe/Paris')::date;
begin
  if uid is null then return null; end if;
  insert into public.user_registry (user_id, email, created_at, referral_code)
    select uid, u.email, coalesce(u.created_at, now()), public._new_code() from auth.users u where u.id = uid
    on conflict (user_id) do nothing;
  if public._flag('statistiques') then
    update public.user_registry set
      first_seen_at = coalesce(first_seen_at, now()), last_seen_at = now(),
      last_login_at = case when p_kind in ('login', 'signup') then now() else last_login_at end,
      last_active_at = case when p_kind = 'edit' then now() else last_active_at end,
      device_type = case when p_device in ('android', 'ios', 'web', 'autre') then p_device else device_type end,
      os_version = coalesce(left(nullif(p_os, ''), 30), os_version),
      app_version = coalesce(left(nullif(p_version, ''), 30), app_version),
      agency = coalesce(left(nullif(p_agency, ''), 30), agency)
    where user_id = uid;
    if p_kind in ('open', 'login', 'signup', 'edit') then
      insert into public.activity_days (user_id, day, opens, edits)
        values (uid, today, case when p_kind = 'edit' then 0 else 1 end, case when p_kind = 'edit' then 1 else 0 end)
        on conflict (user_id, day) do update set
          opens = public.activity_days.opens + excluded.opens, edits = public.activity_days.edits + excluded.edits;
    end if;
  end if;
  -- Parrainage : seulement à l'inscription, pour un compte de moins de 24 h, jamais soi-même, une seule fois.
  if p_kind = 'signup' and nullif(p_ref, '') is not null and public._flag('partage') then
    select user_id into owner from public.user_registry where referral_code = upper(left(p_ref, 12));
    update public.user_registry set referred_by = owner, referred_by_code = upper(left(p_ref, 12)), referred_at = now()
      where user_id = uid and owner is not null and owner <> uid and referred_by is null and created_at > now() - interval '1 day';
  end if;
  select * into r from public.user_registry where user_id = uid;
  return jsonb_build_object('status', r.status, 'code', r.referral_code,
    'referrals', (select count(*) from public.user_registry where referred_by = uid));
end $$;

create or replace function public.update_my_registry(p_first text, p_last text, p_phone text) returns void
language sql security definer set search_path = public as $$
  update public.user_registry set first_name = left(nullif(trim(p_first), ''), 60), last_name = left(nullif(trim(p_last), ''), 60),
    phone = left(nullif(trim(p_phone), ''), 25) where user_id = auth.uid();
$$;

create or replace function public.track_link_visit(p_code text, p_visitor text) returns void
language sql security definer set search_path = public as $$
  insert into public.link_visits (code, visitor)
    select upper(left(p_code, 12)), left(p_visitor, 40)
    where public._flag('partage') and nullif(p_visitor, '') is not null
      and exists (select 1 from public.user_registry where referral_code = upper(left(p_code, 12)))
    on conflict do nothing;
$$;

create or replace function public.track_share(p_channel text default null) returns void
language sql security definer set search_path = public as $$
  insert into public.share_events (user_id, channel) select auth.uid(), left(p_channel, 20) where auth.uid() is not null and public._flag('partage');
$$;

-- ============================================================================
-- Fonctions du centre d'administration (refusées à tout compte qui n'est pas administrateur)
-- ============================================================================
create or replace function public._require_admin() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'ACCES_REFUSE'; end if;
end $$;

create or replace function public.admin_whoami(p_login boolean default false) returns jsonb
language plpgsql security definer set search_path = public, auth as $$
declare listed boolean := exists (select 1 from public.admins where user_id = auth.uid());
begin
  if public.is_admin() and p_login then perform public._log('connexion_admin', '{}'::jsonb); end if;
  return jsonb_build_object('admin', public.is_admin(), 'listed', listed,
    'mfa', exists (select 1 from auth.mfa_factors where user_id = auth.uid() and status = 'verified'),
    'aal', coalesce(auth.jwt() ->> 'aal', 'aal1'), 'email', (select email from auth.users where id = auth.uid()));
end $$;

create or replace function public.admin_stats() returns jsonb
language plpgsql security definer set search_path = public, auth as $$
declare t date := (now() at time zone 'Europe/Paris')::date; res jsonb;
begin
  perform public._require_admin();
  with reg as (select *, (created_at at time zone 'Europe/Paris')::date as cday from public.user_registry),
  act as (select * from public.activity_days)
  select jsonb_build_object(
    'generated_at', now(),
    'users', (select count(*) from reg),
    'signups_today', (select count(*) from reg where cday = t),
    'signups_week', (select count(*) from reg where cday >= date_trunc('week', t)::date),
    'signups_month', (select count(*) from reg where cday >= date_trunc('month', t)::date),
    'status_active', (select count(*) from reg where status = 'actif'),
    'status_suspended', (select count(*) from reg where status = 'suspendu'),
    'deleted', (select coalesce(sum(nombre), 0) from public.stats_comptes_supprimes),
    'active_today', (select count(distinct user_id) from act where day = t and edits > 0),
    'active_7', (select count(distinct user_id) from act where day > t - 7 and edits > 0),
    'active_30', (select count(distinct user_id) from act where day > t - 30 and edits > 0),
    'opened_today', (select count(distinct user_id) from act where day = t and opens > 0),
    'opened_7', (select count(distinct user_id) from act where day > t - 7 and opens > 0),
    'inactive_30', (select count(*) from reg where not exists (select 1 from act where act.user_id = reg.user_id and act.day > t - 30 and act.edits > 0)),
    'new_7', (select count(*) from reg where cday > t - 7),
    'recurring_30', (select count(*) from (select user_id from act where day > t - 30 and (edits > 0 or opens > 0) group by user_id having count(*) >= 2) x),
    'return_base', (select count(*) from reg where cday <= t - 7),
    'return_back', (select count(*) from reg where cday <= t - 7 and exists (select 1 from act where act.user_id = reg.user_id and act.day > reg.cday)),
    'last_seen', (select max(last_seen_at) from reg),
    'devices', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select coalesce(device_type, 'inconnu') k, count(*) n from reg group by 1) d),
    'daily_signups', (select jsonb_agg(jsonb_build_array(d, (select count(*) from reg where cday = d)) order by d) from generate_series(t - 29, t, interval '1 day') g(d0), lateral (select d0::date d) x),
    'weekly_signups', (select jsonb_agg(jsonb_build_array(w, (select count(*) from reg where cday >= w and cday < w + 7)) order by w) from generate_series(date_trunc('week', t)::date - 77, date_trunc('week', t)::date, interval '7 day') g(w0), lateral (select w0::date w) x),
    'monthly_signups', (select jsonb_agg(jsonb_build_array(m, (select count(*) from reg where date_trunc('month', cday)::date = m)) order by m) from generate_series(date_trunc('month', t)::date - interval '11 month', date_trunc('month', t)::date, interval '1 month') g(m0), lateral (select m0::date m) x),
    'daily_active', (select jsonb_agg(jsonb_build_array(d, (select count(distinct user_id) from act where day = d and edits > 0)) order by d) from generate_series(t - 29, t, interval '1 day') g(d0), lateral (select d0::date d) x),
    'shares', (select count(*) from public.share_events),
    'link_visits', (select count(*) from public.link_visits),
    'referred_signups', (select count(*) from reg where referred_by is not null),
    'direct_signups', (select count(*) from reg where referred_by is null),
    'leaderboard', (select coalesce(jsonb_agg(x order by x.n desc), '[]'::jsonb) from (
        select o.user_id, o.first_name, o.last_name, o.email, o.referral_code, count(r.user_id) n,
               (select count(*) from public.link_visits v where v.code = o.referral_code) visits
        from public.user_registry o join public.user_registry r on r.referred_by = o.user_id
        group by o.user_id order by n desc limit 20) x),
    'config', (select to_jsonb(c) from public.app_config c where id = 1)
  ) into res;
  return res;
end $$;

-- Registre : recherche (nom, prénom, e-mail, téléphone), filtre, tri et pagination côté serveur.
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

create or replace function public.admin_user(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_admin();
  return (select to_jsonb(r) || jsonb_build_object(
      'referrals', (select coalesce(jsonb_agg(jsonb_build_object('email', x.email, 'first_name', x.first_name, 'last_name', x.last_name, 'at', x.referred_at)), '[]'::jsonb) from public.user_registry x where x.referred_by = r.user_id),
      'active_days_30', (select count(*) from public.activity_days a where a.user_id = r.user_id and a.day > (now() at time zone 'Europe/Paris')::date - 30 and a.edits > 0),
      'shifts', (select coalesce(jsonb_array_length(d.state -> 'shifts'), 0) from public.user_data d where d.user_id = r.user_id),
      'data_updated_at', (select d.updated_at from public.user_data d where d.user_id = r.user_id))
    from public.user_registry r where r.user_id = p_id);
end $$;

create or replace function public.admin_set_status(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_admin();
  if p_status not in ('actif', 'suspendu') then raise exception 'STATUT_INVALIDE'; end if;
  update public.user_registry set status = p_status where user_id = p_id;
  perform public._log(case when p_status = 'suspendu' then 'compte_suspendu' else 'compte_reactive' end,
    jsonb_build_object('user_id', p_id, 'email', (select email from public.user_registry where user_id = p_id)));
end $$;

-- Arrêt général, message, interrupteurs. L'état précédent est gardé dans le journal (restauration possible).
create or replace function public.admin_set_config(p_maintenance boolean, p_message text, p_eta timestamptz, p_flags jsonb, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public, auth as $$
declare before public.app_config; after public.app_config; act text; checks jsonb;
begin
  perform public._require_admin();
  select * into before from public.app_config where id = 1;
  checks := jsonb_build_object('base_de_donnees', true, 'comptes', (select count(*) from auth.users), 'donnees', (select count(*) from public.user_data));
  update public.app_config set maintenance = coalesce(p_maintenance, maintenance), message = coalesce(nullif(trim(p_message), ''), message),
    eta = p_eta, flags = coalesce(p_flags, flags), updated_at = now(), updated_by = (select email from auth.users where id = auth.uid())
  where id = 1 returning * into after;
  act := case when not before.maintenance and after.maintenance then 'arret_general'
              when before.maintenance and not after.maintenance then 'reactivation'
              when before.flags is distinct from after.flags then 'interrupteurs'
              when before.message is distinct from after.message or before.eta is distinct from after.eta then 'message_maintenance'
              else 'configuration' end;
  perform public._log(act, jsonb_build_object('before', to_jsonb(before), 'after', to_jsonb(after), 'note', p_note, 'verifications', checks));
  return jsonb_build_object('config', to_jsonb(after), 'action', act, 'verifications', checks);
end $$;

create or replace function public.admin_set_contact(p_contact text) returns void
language plpgsql security definer set search_path = public, auth as $$
declare before text;
begin
  perform public._require_admin();
  select contact into before from public.app_config where id = 1;
  update public.app_config set contact = left(nullif(trim(p_contact), ''), 120), updated_at = now() where id = 1;
  perform public._log('contact_confidentialite', jsonb_build_object('avant', before, 'apres', left(nullif(trim(p_contact), ''), 120)));
end $$;

create or replace function public.admin_restore_config(p_log_id bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b jsonb;
begin
  perform public._require_admin();
  select details -> 'before' into b from public.admin_log where id = p_log_id;
  if b is null then raise exception 'RIEN_A_RESTAURER'; end if;
  return public.admin_set_config((b ->> 'maintenance')::boolean, b ->> 'message', (b ->> 'eta')::timestamptz, b -> 'flags', 'restauration du journal n° ' || p_log_id);
end $$;

create or replace function public.admin_log_list(p_page int default 1, p_size int default 50) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_admin();
  return jsonb_build_object('total', (select count(*) from public.admin_log),
    'rows', coalesce((select jsonb_agg(l) from (select id, at, admin_email, action, details from public.admin_log order by id desc
      limit least(greatest(p_size, 1), 200) offset (greatest(p_page, 1) - 1) * least(greatest(p_size, 1), 200)) l), '[]'::jsonb));
end $$;

-- Événements notés depuis le centre d'administration (exports du registre, consultation d'une fiche).
create or replace function public.admin_log_event(p_action text, p_details jsonb default '{}'::jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_admin();
  if p_action not in ('export_registre_csv', 'export_registre_excel', 'consultation_fiche') then raise exception 'ACTION_INVALIDE'; end if;
  perform public._log(p_action, p_details);
end $$;

-- Droits d'exécution : rien pour les visiteurs, sauf la visite d'un lien personnel.
revoke all on function public.is_admin(), public._flag(text), public._log(text, jsonb), public._new_code(), public._count_deleted(), public._on_new_user(),
  public.can_write_data(), public._require_admin() from public, anon;
revoke all on function public.track_activity(text, text, text, text, text, text), public.update_my_registry(text, text, text), public.track_share(text),
  public.admin_whoami(boolean), public.admin_stats(), public.admin_users(text, text, text, text, int, int), public.admin_user(uuid),
  public.admin_set_status(uuid, text), public.admin_set_config(boolean, text, timestamptz, jsonb, text), public.admin_restore_config(bigint),
  public.admin_log_list(int, int), public.admin_log_event(text, jsonb), public.track_link_visit(text, text), public.admin_set_contact(text) from public, anon;
grant execute on function public.admin_set_contact(text) to authenticated;
grant execute on function public.is_admin(), public._flag(text), public.can_write_data() to authenticated;
grant execute on function public.track_activity(text, text, text, text, text, text), public.update_my_registry(text, text, text), public.track_share(text),
  public.admin_whoami(boolean), public.admin_stats(), public.admin_users(text, text, text, text, int, int), public.admin_user(uuid),
  public.admin_set_status(uuid, text), public.admin_set_config(boolean, text, timestamptz, jsonb, text), public.admin_restore_config(bigint),
  public.admin_log_list(int, int), public.admin_log_event(text, jsonb) to authenticated;
grant execute on function public.track_link_visit(text, text) to anon, authenticated;

-- ============================================================================
-- DERNIÈRE ÉTAPE : votre compte devient administrateur (remplacez l'e-mail si besoin).
-- ============================================================================
-- ⚠ Remplacez VOTRE_EMAIL ci-dessous par l'adresse e-mail de VOTRE compte Mes heures (en gardant les apostrophes).
insert into public.admins (user_id) select id from auth.users where lower(email) = lower(trim('VOTRE_EMAIL')) on conflict do nothing;
do $$ begin
  if not exists (select 1 from public.admins) then
    raise exception 'ARRÊT : aucun compte ne correspond à l''e-mail indiqué (VOTRE_EMAIL remplacé ?). TOUT est annulé, rien n''a été modifié.';
  end if;
end $$;

commit;

-- Vérification : doit afficher votre e-mail et le nombre de comptes dans le registre.
select (select string_agg(u.email, ', ') from public.admins a join auth.users u on u.id = a.user_id) as administrateurs,
       (select count(*) from public.user_registry) as comptes_dans_le_registre,
       (select count(*) from public.sauvegarde_user_data_20261208) as lignes_sauvegardees;
