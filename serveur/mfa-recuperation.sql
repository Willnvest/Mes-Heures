-- ============================================================================
-- MES HEURES : RÉCUPÉRATION de l'accès administrateur si le téléphone de double authentification est perdu
-- À N'UTILISER QU'EN CAS DE PERTE. Ce n'est pas un moyen de « désactiver » la double authentification par confort.
--
-- Vérification renforcée de l'identité : ce script ne peut être lancé que depuis le tableau de bord Supabase
-- (SQL Editor), donc par la personne qui contrôle le compte Supabase propriétaire du projet — une connexion distincte
-- de MES HEURES. Aucune fonction de l'application ne permet de retirer une clé vérifiée sans le code à 6 chiffres.
--
-- 1. Remplacer VOTRE_EMAIL par l'adresse du compte administrateur concerné (ligne marquée ▶).
-- 2. Run. Les clés de double authentification de CE compte sont retirées (et inscrites au journal si v24 est installée).
-- 3. Se reconnecter au centre d'administration et RÉACTIVER immédiatement la double authentification.
-- ============================================================================
begin;
do $$
declare uid uuid := (select id from auth.users where lower(email) = lower('VOTRE_EMAIL')); -- ▶ à remplacer
  n int;
begin
  if uid is null then raise exception 'ARRÊT : aucun compte avec cette adresse. Rien n''a été modifié.'; end if;
  if not exists (select 1 from public.admins where user_id = uid) then raise exception 'ARRÊT : ce compte n''est pas administrateur. Rien n''a été modifié.'; end if;
  delete from auth.mfa_factors where user_id = uid; get diagnostics n = row_count;
  insert into public.admin_log (admin_id, admin_email, action, details)
    values (uid, (select email from auth.users where id = uid), 'mfa_recuperation', jsonb_build_object('cles_retirees', n, 'par', 'tableau de bord Supabase'));
  raise notice 'Clés retirées : %. Réactivez la double authentification tout de suite.', n;
end $$;
commit;
