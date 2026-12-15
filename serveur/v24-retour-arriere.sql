-- MES HEURES v24 : RETOUR ARRIÈRE de serveur/v24-mfa-journal.sql (retire le déclencheur et sa fonction ;
-- les lignes déjà écrites au journal sont conservées). Une seule transaction.
begin;
drop trigger if exists mes_heures_journal_mfa on auth.mfa_factors;
drop function if exists public._journal_mfa();
commit;
