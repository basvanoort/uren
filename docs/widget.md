# Widget op het vergrendelscherm

Een web-app kan zelf geen widgets maken; dat kan op de iPhone alleen een app uit de App Store.
Daarom gebruikt Uren de gratis app **Scriptable**, die een script als widget kan tonen. Het script
staat in `widget/uren-widget.js`.

De widget laat zien of de klok loopt, met een **tikkende timer** vanaf je starttijd. Die timer telt
de iPhone zelf bij; daarvoor hoeft de widget niet te verversen. Loopt er geen klok, dan staat er hoeveel
je vandaag hebt gewerkt.

## Eenmalig instellen

1. Installeer **Scriptable** uit de App Store (gratis, van Simon B. Støvring).
2. Open in Safari: <https://raw.githubusercontent.com/basvanoort/uren/main/widget/uren-widget.js>,
   selecteer alle tekst en kopieer die.
3. Open Scriptable, tik op **+**, plak de tekst, en tik bovenaan op de naam om het script `Uren` te noemen.
4. Tik op ▶︎ (afspelen). Scriptable vraagt om je token: maak er een aan in de Uren-app onder
   **Beheer → Siri-opdrachten → Nieuw token** en plak het. Het wordt in de iOS-sleutelhanger bewaard.
   Daarna zie je een voorbeeld van de widget.

## Widget op het vergrendelscherm zetten

1. Houd het vergrendelscherm ingedrukt en tik op **Pas aan** → **Toegangsscherm**.
2. Tik op het vak met widgets onder de klok en kies **Scriptable**.
3. Kies de **rechthoekige** widget (de breedste), en daarna in de widget bij **Script**: `Uren`.
4. Tik op **Gereed**.

Er is ook een kleine ronde variant, een regel boven de klok (inline) en een widget voor het beginscherm;
het script past zich aan de plek aan.

## Goed om te weten

- **Starten en stoppen:** iOS bepaalt zelf wanneer een widget nieuwe gegevens ophaalt, meestal
  eens per 5 tot 15 minuten. Na in- of uitklokken kan het dus even duren voor de widget het weet.
  De timer zelf loopt wel per seconde mee.
- **Tik op de widget** om de Uren-app te openen.
- **Token intrekken** in de Uren-app zet ook de widget uit. Een nieuw token instellen: verwijder
  `uren-token` door het script in Scriptable aan te passen, of verwijder en installeer het script opnieuw.
