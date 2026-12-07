-- Vraag "Ben je nog aan het werk?" als de klok om 17:30 nog loopt.
-- bevestigd_op: wanneer je op "Ja" tikte; daarna komt de vraag pas de volgende dag weer.
alter table entries add column bevestigd_op timestamptz;

-- pg_cron rekent in UTC. 17:30 Nederlandse tijd is 16:30 UTC in de winter en 15:30 UTC in de
-- zomer; de taak draait op beide momenten en de functie doet alleen iets als het in Nederland 17:30 is.
select cron.schedule('nog-aan-het-werk', '30 15,16 * * *', format(
  $cmd$select net.http_post(
    url := 'https://ufandoutisuqwgpvwpsx.supabase.co/functions/v1/uren',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer %s'),
    body := '{"actie": "herinner-alle"}'::jsonb)$cmd$,
  (select waarde from public.systeem where naam = 'backup_sleutel')));

-- Persoonlijke instellingen. klok_meldingen: ook een melding bij elk in- en uitklokken
-- (houdt de badge bij, ook bij klokken via Siri). Standaard aan; uit te zetten onder Beheer → Meldingen.
create table instellingen (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique default auth.uid() references auth.users on delete cascade,
  klok_meldingen boolean not null default true
);
alter table instellingen enable row level security;
create policy eigen_rijen on instellingen for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create or replace function public.klok_gewijzigd() returns trigger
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
  if not coalesce((select klok_meldingen from public.instellingen where user_id = gebruiker), true) then return null; end if;
  if not exists (select 1 from public.push_abonnementen where user_id = gebruiker) then return null; end if;
  perform net.http_post(
    url := 'https://ufandoutisuqwgpvwpsx.supabase.co/functions/v1/uren',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select waarde from public.systeem where naam = 'backup_sleutel')),
    body := jsonb_build_object('actie', 'push-klok', 'user_id', gebruiker));
  return null;
end $$;
