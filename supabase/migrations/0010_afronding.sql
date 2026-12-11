-- Afronden van in- en uitkloktijden op een aantal minuten (1 = niet afronden). Standaard een kwartier.
alter table instellingen add column afronding_min integer not null default 15
  check (afronding_min in (1, 5, 10, 15, 30));
