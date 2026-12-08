-- ============================================================================
-- MES HEURES : RETOUR ARRIÈRE de la migration admin.sql (à n'utiliser qu'en cas de problème)
-- Une seule transaction : en cas d'erreur, rien n'est appliqué.
--
-- CE QUE FAIT CE SCRIPT
--  · remet les 3 règles d'écriture d'origine sur user_data (chacun écrit sa ligne, sans autre condition) ;
--  · retire le déclencheur posé sur la création des comptes ;
--  · remet l'application en ligne (plus d'arrêt général, tous les interrupteurs actifs).
-- CE QU'IL NE FAIT PAS (volontairement)
--  · il ne supprime AUCUN compte, AUCUNE donnée horaire, AUCUNE table : les comptes et les heures créés après
--    la migration restent intacts et continuent de fonctionner normalement ;
--  · il ne restaure PAS la sauvegarde du 8 décembre (la restaurer écraserait les heures saisies depuis).
-- CONSÉQUENCES À CONNAÎTRE
--  · les comptes créés ensuite ne seront plus ajoutés automatiquement au registre (ils le seront à leur
--    prochaine ouverture de l'application, tant que la fonction track_activity existe) ;
--  · une suspension de compte n'est plus appliquée par le serveur (seulement affichée par l'application) ;
--  · l'arrêt général et les interrupteurs ne sont plus imposés par le serveur, seulement par l'application.
-- ============================================================================
begin;
update public.app_config set maintenance = false, flags = '{}'::jsonb where id = 1;
drop trigger if exists mes_heures_nouvel_utilisateur on auth.users;
drop policy if exists "creer ses donnees" on public.user_data;
drop policy if exists "modifier ses donnees" on public.user_data;
drop policy if exists "supprimer ses donnees" on public.user_data;
create policy "creer ses donnees" on public.user_data for insert to authenticated with check (user_id = auth.uid());
create policy "modifier ses donnees" on public.user_data for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "supprimer ses donnees" on public.user_data for delete to authenticated using (user_id = auth.uid());
commit;
-- Restauration de la sauvegarde : NE PAS l'utiliser sans décision explicite. La ligne ci-dessous n'ajoute que les
-- comptes ABSENTS de user_data (elle n'écrase jamais des heures existantes) :
-- insert into public.user_data select * from public.sauvegarde_user_data_20261208 on conflict (user_id) do nothing;
select 'Retour arrière effectué' as resultat,
       (select count(*) from public.user_data) as lignes_de_donnees_conservees,
       (select count(*) from auth.users) as comptes_conserves;
