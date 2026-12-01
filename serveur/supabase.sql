-- Mes heures : sauvegarde en ligne des données de chaque utilisateur.
-- Chaque personne ne peut lire et modifier QUE sa propre ligne (Row Level Security).
create table if not exists public.user_data (
  user_id    uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  state      jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.user_data enable row level security;

drop policy if exists "lire ses donnees" on public.user_data;
drop policy if exists "creer ses donnees" on public.user_data;
drop policy if exists "modifier ses donnees" on public.user_data;
drop policy if exists "supprimer ses donnees" on public.user_data;
create policy "lire ses donnees" on public.user_data for select to authenticated using (user_id = auth.uid());
create policy "creer ses donnees" on public.user_data for insert to authenticated with check (user_id = auth.uid());
create policy "modifier ses donnees" on public.user_data for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "supprimer ses donnees" on public.user_data for delete to authenticated using (user_id = auth.uid());

-- Suppression de son propre compte (droit à l'effacement) : efface aussi ses données.
create or replace function public.delete_my_account() returns void
language sql security definer set search_path = public, auth as $$
  delete from auth.users where id = auth.uid();
$$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- Droits d'accès à la table pour les utilisateurs connectés (sans cette ligne : « permission denied for table user_data »)
grant select, insert, update, delete on table public.user_data to authenticated;
