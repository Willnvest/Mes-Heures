-- ============================================================================
-- MES HEURES : DIAGNOSTIC EN LECTURE SEULE (ne modifie rien, peut être lancé autant de fois que voulu)
-- Supabase → SQL Editor → coller tout → Run → envoyer une capture du tableau affiché.
-- ============================================================================
select 1 as ordre, 'Projet (base)' as controle, current_database() || ' · ' || split_part(version(), ' ', 2) as resultat
union all select 2, 'Tables du schéma public', coalesce((select string_agg(tablename, ', ' order by tablename) from pg_tables where schemaname = 'public'), '(aucune)')
union all select 3, 'Colonnes de user_data', coalesce((select string_agg(column_name || ' ' || data_type, ', ' order by ordinal_position) from information_schema.columns where table_schema = 'public' and table_name = 'user_data'), 'TABLE ABSENTE')
union all select 4, 'Règles RLS de user_data', coalesce((select string_agg(policyname || ' [' || cmd || ']', ', ' order by policyname) from pg_policies where schemaname = 'public' and tablename = 'user_data'), '(aucune)')
union all select 5, 'RLS activée sur user_data', coalesce((select relrowsecurity::text from pg_class where oid = to_regclass('public.user_data')), 'TABLE ABSENTE')
union all select 6, 'Nombre de comptes', (select count(*)::text from auth.users)
union all select 7, 'Nombre de lignes de données', coalesce((select count(*)::text from public.user_data), 'TABLE ABSENTE')
union all select 8, 'Données sans compte (orphelines)', coalesce((select count(*)::text from public.user_data d where not exists (select 1 from auth.users u where u.id = d.user_id)), '—')
union all select 9, 'Fonctions publiques', coalesce((select string_agg(p.proname, ', ' order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'), '(aucune)')
union all select 10, 'Déclencheurs sur auth.users', coalesce((select string_agg(tgname, ', ') from pg_trigger where tgrelid = 'auth.users'::regclass and not tgisinternal), '(aucun)')
union all select 11, 'Table auth.mfa_factors présente', (to_regclass('auth.mfa_factors') is not null)::text
union all select 12, 'Migration admin déjà appliquée', (to_regclass('public.app_config') is not null)::text
order by ordre;
