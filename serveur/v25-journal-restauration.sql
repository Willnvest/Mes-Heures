-- MES HEURES v25 — Journal de la restauration de version.
-- Permet à la fonction serveur « restauration » (clé secrète Supabase, jamais envoyée aux téléphones)
-- d'AJOUTER une ligne au journal d'administration. Aucun autre droit : ni lecture, ni modification,
-- ni suppression. Aucune donnée n'est modifiée. Une seule transaction. Retour arrière :
-- serveur/v25-retour-arriere.sql
begin;
do $$
begin
  if to_regclass('public.admin_log') is null then raise exception 'Table public.admin_log absente : installer admin.sql d''abord.'; end if;
  if to_regclass('public.admin_log_id_seq') is null then raise exception 'Séquence public.admin_log_id_seq absente.'; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then raise exception 'Rôle service_role absent.'; end if;
end $$;
grant insert on table public.admin_log to service_role;
grant usage on sequence public.admin_log_id_seq to service_role;
-- Contrôle : l'ajout est permis, rien d'autre ne l'est.
do $$
begin
  if not has_table_privilege('service_role', 'public.admin_log', 'INSERT') then raise exception 'Contrôle : INSERT non accordé.'; end if;
  if has_table_privilege('service_role', 'public.admin_log', 'SELECT') or has_table_privilege('service_role', 'public.admin_log', 'UPDATE')
     or has_table_privilege('service_role', 'public.admin_log', 'DELETE') then raise exception 'Contrôle : droits plus larges que prévu, transaction annulée.'; end if;
  if has_table_privilege('anon', 'public.admin_log', 'INSERT') or has_table_privilege('authenticated', 'public.admin_log', 'INSERT') then raise exception 'Contrôle : le journal ne doit pas être ouvert aux visiteurs ni aux utilisateurs.'; end if;
end $$;
commit;
