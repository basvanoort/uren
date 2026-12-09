-- Tweede kantoor. De bestaande waarde 'kantoor' is Kantoor Bergeijk; 'kantoor_krefeld' komt erbij.
alter table entries drop constraint entries_locatie_check;
alter table entries add constraint entries_locatie_check
  check (locatie in ('kantoor', 'kantoor_krefeld', 'thuis', 'onderweg'));
