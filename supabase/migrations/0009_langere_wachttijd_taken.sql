-- pg_net wacht standaard 5 seconden op de functie en breekt daarna af. Bij een koude start met een
-- melding naar Apple is dat te kort: de vraag om 17:30 werd daardoor niet verstuurd.
-- Alle aanroepen vanuit de database krijgen nu 30 seconden.
select cron.schedule('nog-aan-het-werk', '30 15,16 * * *', format(
  $cmd$select net.http_post(
    url := 'https://ufandoutisuqwgpvwpsx.supabase.co/functions/v1/uren',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer %s'),
    body := '{"actie": "herinner-alle"}'::jsonb,
    timeout_milliseconds := 30000)$cmd$,
  (select waarde from public.systeem where naam = 'backup_sleutel')));

select cron.schedule('ochtendvraag', '30 6,7 * * 1-5', format(
  $cmd$select net.http_post(
    url := 'https://ufandoutisuqwgpvwpsx.supabase.co/functions/v1/uren',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer %s'),
    body := '{"actie": "ochtend-alle"}'::jsonb,
    timeout_milliseconds := 30000)$cmd$,
  (select waarde from public.systeem where naam = 'backup_sleutel')));

-- klok_gewijzigd(): zelfde als in 0006, met timeout_milliseconds := 30000 bij net.http_post.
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
    body := jsonb_build_object('actie', 'push-klok', 'user_id', gebruiker),
    timeout_milliseconds := 30000);
  return null;
end $$;
