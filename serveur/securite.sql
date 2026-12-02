-- ============================================================================
-- MES HEURES : renforcement et vérification de la sécurité (à lancer UNE fois)
-- Supabase → SQL Editor → coller TOUT ce fichier → Run.
-- Ne supprime aucune donnée. Peut être relancé sans risque.
-- ============================================================================

-- 1. Les visiteurs non connectés (rôle « anon ») n'ont rien à faire dans la table : on retire tout droit.
revoke all on table public.user_data from anon;

-- 2. Les utilisateurs connectés gardent exactement les droits nécessaires (déjà donnés le 1er décembre).
grant select, insert, update, delete on table public.user_data to authenticated;

-- 3. Vérifications : le résultat s'affiche en bas. Chaque ligne doit indiquer « OK ».
select 'Sécurité par ligne (RLS) activée' as controle,
       case when relrowsecurity then 'OK' else 'PROBLÈME' end as resultat
  from pg_class where oid = 'public.user_data'::regclass
union all
select 'Règles d''accès : 4 attendues (lire, créer, modifier, supprimer)',
       case when count(*) = 4 then 'OK' else 'PROBLÈME : ' || count(*) end
  from pg_policies where schemaname = 'public' and tablename = 'user_data'
union all
select 'Chaque règle limite l''accès au propriétaire (auth.uid())',
       case when bool_and(coalesce(qual, '') || coalesce(with_check, '') like '%auth.uid()%') then 'OK' else 'PROBLÈME' end
  from pg_policies where schemaname = 'public' and tablename = 'user_data'
union all
select 'Aucun droit pour les non-connectés (anon)',
       case when count(*) = 0 then 'OK' else 'PROBLÈME' end
  from information_schema.role_table_grants where table_schema = 'public' and table_name = 'user_data' and grantee = 'anon'
union all
select 'Suppression d''un compte = suppression de ses données (cascade)',
       case when count(*) = 1 then 'OK' else 'PROBLÈME' end
  from pg_constraint where conrelid = 'public.user_data'::regclass and contype = 'f' and confdeltype = 'c'
union all
select 'Aucune donnée orpheline (données sans compte)',
       case when count(*) = 0 then 'OK' else 'PROBLÈME : ' || count(*) end
  from public.user_data d where not exists (select 1 from auth.users u where u.id = d.user_id)
union all
select 'Fonction de suppression de compte réservée aux connectés',
       case when has_function_privilege('anon', 'public.delete_my_account()', 'execute') then 'PROBLÈME' else 'OK' end;
