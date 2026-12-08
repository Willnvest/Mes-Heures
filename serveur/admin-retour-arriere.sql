-- ============================================================================
-- MES HEURES : RETOUR ARRIÈRE de la migration admin.sql (à n'utiliser qu'en cas de problème)
-- Remet le fonctionnement d'avant : règles d'accès d'origine, plus de blocage d'inscription.
-- Ne supprime AUCUNE donnée : les nouvelles tables (registre, journal, statistiques) sont gardées.
-- ============================================================================
update public.app_config set maintenance = false, flags = '{}'::jsonb where id = 1;
drop trigger if exists mes_heures_nouvel_utilisateur on auth.users;
drop policy if exists "creer ses donnees" on public.user_data;
drop policy if exists "modifier ses donnees" on public.user_data;
drop policy if exists "supprimer ses donnees" on public.user_data;
create policy "creer ses donnees" on public.user_data for insert to authenticated with check (user_id = auth.uid());
create policy "modifier ses donnees" on public.user_data for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "supprimer ses donnees" on public.user_data for delete to authenticated using (user_id = auth.uid());
-- Si des données d'utilisateurs devaient être restaurées depuis la sauvegarde du 8 décembre (à faire seulement sur décision) :
-- insert into public.user_data select * from public.sauvegarde_user_data_20261208 on conflict (user_id) do nothing;
select 'Retour arrière effectué' as resultat;
