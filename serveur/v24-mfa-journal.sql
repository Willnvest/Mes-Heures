-- ============================================================================
-- MES HEURES v24 : journal de la double authentification des administrateurs
-- À lancer APRÈS serveur/v22-profil.sql. Supabase → SQL Editor → coller TOUT ce fichier → Run.
-- ADDITIF : ajoute une fonction et un déclencheur qui inscrivent au journal d'administration chaque étape de la double
-- authentification d'un ADMINISTRATEUR (activation commencée, activée, clé révoquée, activation abandonnée supprimée).
-- Ne lit ni n'inscrit JAMAIS la clé secrète. Ne modifie, n'ajoute ni ne supprime aucune donnée existante.
-- Une seule transaction : à la moindre erreur, rien n'est appliqué. Retour arrière : serveur/v24-retour-arriere.sql
-- ============================================================================
begin;

do $$
begin
  if to_regclass('public.admin_log') is null or to_regclass('public.admins') is null then
    raise exception 'ARRÊT : le centre d''administration (admin.sql) n''est pas installé. Rien n''a été modifié.';
  end if;
  if to_regclass('auth.mfa_factors') is null then
    raise exception 'ARRÊT : table auth.mfa_factors introuvable. Rien n''a été modifié.';
  end if;
end $$;

create or replace function public._journal_mfa() returns trigger
language plpgsql security definer set search_path = public, auth as $$
declare uid uuid := coalesce(new.user_id, old.user_id); act text;
begin
  if not exists (select 1 from public.admins where user_id = uid) then return null; end if; -- seuls les administrateurs
  act := case
    when tg_op = 'INSERT' then 'mfa_activation_demarree'
    when tg_op = 'UPDATE' and new.status::text = 'verified' and old.status::text is distinct from 'verified' then 'mfa_activee'
    when tg_op = 'DELETE' and old.status::text = 'verified' then 'mfa_revoquee'
    when tg_op = 'DELETE' then 'mfa_tentative_supprimee'
    else null end;
  if act is not null then
    insert into public.admin_log (admin_id, admin_email, action, details)
    values (uid, (select email from auth.users where id = uid), act,
            jsonb_build_object('facteur', left(coalesce(new.id, old.id)::text, 8), 'type', coalesce(new.factor_type, old.factor_type)::text));
  end if;
  return null;
end $$;
revoke all on function public._journal_mfa() from public, anon, authenticated;

drop trigger if exists mes_heures_journal_mfa on auth.mfa_factors;
create trigger mes_heures_journal_mfa after insert or update of status or delete on auth.mfa_factors
  for each row execute function public._journal_mfa();

commit;

-- Vérification : 1 déclencheur attendu, et l'état actuel des facteurs des administrateurs (sans aucune clé).
select (select count(*) from pg_trigger where tgname = 'mes_heures_journal_mfa') as declencheur_installe,
       (select count(*) from auth.mfa_factors f join public.admins a on a.user_id = f.user_id where f.status::text = 'verified') as cles_verifiees_admin,
       (select count(*) from auth.mfa_factors f join public.admins a on a.user_id = f.user_id where f.status::text <> 'verified') as activations_non_terminees_admin;
