-- MES HEURES v25 — Retour arrière de v25-journal-restauration.sql (une seule transaction, aucune donnée touchée).
begin;
revoke insert on table public.admin_log from service_role;
revoke usage on sequence public.admin_log_id_seq from service_role;
commit;
