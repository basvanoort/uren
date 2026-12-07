-- Ochtendvraag "Ben je al aan het werk en vergeten in te checken?" om 08:30 op werkdagen.
-- ochtend_beantwoord: de dag waarop je "Nee" zei; die dag wordt niet opnieuw gevraagd.
alter table instellingen add column ochtend_beantwoord date;

-- 08:30 Nederlandse tijd is 07:30 UTC in de winter en 06:30 UTC in de zomer; de functie
-- doet alleen iets als het in Nederland 08:30 is. Weekend en vrije dagen vallen af via de normuren.
select cron.schedule('ochtendvraag', '30 6,7 * * 1-5', format(
  $cmd$select net.http_post(
    url := 'https://ufandoutisuqwgpvwpsx.supabase.co/functions/v1/uren',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer %s'),
    body := '{"actie": "ochtend-alle"}'::jsonb)$cmd$,
  (select waarde from public.systeem where naam = 'backup_sleutel')));
