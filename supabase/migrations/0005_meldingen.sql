-- Meldingen (Web Push) bij in- en uitklokken, met badge op het app-icoon.

-- Eén rij per apparaat dat meldingen heeft aangezet.
create table push_abonnementen (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  apparaat text not null default '',
  aangemaakt_op timestamptz not null default now()
);
create index push_abonnementen_user on push_abonnementen (user_id);
alter table push_abonnementen enable row level security;
create policy eigen_rijen on push_abonnementen for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Bij elke wijziging aan een lopende klok (starten, stoppen, starttijd aanpassen, verwijderen)
-- vraagt de database de Edge Function een melding te sturen. Dat geldt voor de app, Siri en
-- de locatie-automatisering, omdat ze allemaal in deze tabel schrijven.
-- net.http_post verstuurt pas na de commit, dus de functie ziet de nieuwe stand.
create function public.klok_gewijzigd() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  voor boolean := false;
  na boolean := false;
  gebruiker uuid;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    voor := old.start is not null and old.eind is null;
    gebruiker := old.user_id;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    na := new.start is not null and new.eind is null;
    gebruiker := new.user_id;
  end if;
  if not (voor or na) then return null; end if;
  if tg_op = 'UPDATE' and voor and na and old.start = new.start then return null; end if;
  if not exists (select 1 from public.push_abonnementen where user_id = gebruiker) then return null; end if;
  perform net.http_post(
    url := 'https://ufandoutisuqwgpvwpsx.supabase.co/functions/v1/uren',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select waarde from public.systeem where naam = 'backup_sleutel')),
    body := jsonb_build_object('actie', 'push-klok', 'user_id', gebruiker));
  return null;
end $$;
revoke execute on function public.klok_gewijzigd() from public, anon, authenticated;

create trigger klok_gewijzigd after insert or update or delete on entries
  for each row execute function public.klok_gewijzigd();
