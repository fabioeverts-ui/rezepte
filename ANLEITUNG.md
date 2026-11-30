# Unsere Rezepte – Einrichtung

## ✅ Stand: Supabase ist bereits eingerichtet

Erledigt (durch Claude):
- Supabase-Projekt **«rezepte»** in Zürich angelegt (Gratis-Plan)
- Datenbank, Zugriffsrechte und Foto-Speicher eingerichtet
- Funktionen **import-recipe** und **bring** veröffentlicht
- Zugangsdaten in `config.js` eingetragen

**Deine offenen Schritte (ca. 20 Minuten):**
1. **App online stellen:** Schritt 2 unten (GitHub Pages). Die App liegt danach z. B. unter `https://DEIN-NAME.github.io/rezepte/`.
2. **Adresse in Supabase eintragen:** [Authentication → URL Configuration](https://supabase.com/dashboard/project/ptmglprcchtadtpvhmkw/auth/url-configuration) öffnen und bei **Site URL** die Adresse aus Schritt 1 eintragen, damit der Link in der Bestätigungs-Mail funktioniert.
3. **Bring! verbinden:** [Edge Functions → Secrets](https://supabase.com/dashboard/project/ptmglprcchtadtpvhmkw/functions/secrets) öffnen und `BRING_EMAIL`, `BRING_PASSWORD` sowie optional `BRING_LIST_NAME` hinzufügen (Details in Schritt 6).
4. **Konten erstellen:** Du und deine Freundin registriert euch in der App (Schritt 3).
5. **Registrierung schliessen:** Danach unter [Authentication → Sign In / Providers](https://supabase.com/dashboard/project/ptmglprcchtadtpvhmkw/auth/providers) «Allow new users to sign up» ausschalten.
6. **Auf den Handys installieren:** Schritt 4.

Die Schritte 1 und 6 «Edge Function deployen» unten kannst du überspringen, das ist bereits erledigt.

---

Zeitaufwand: etwa 30–45 Minuten, einmalig. Alles ist kostenlos.

**Ausprobieren ohne Einrichtung:** Öffne `index.html` über einen lokalen Server (siehe Schritt 0). Ohne Supabase-Zugang startet die App im **Demo-Modus**. Dort wird alles nur auf diesem Gerät gespeichert, und der Link-Import ist noch nicht aktiv.

---

## 0. App lokal auf dem Mac ansehen (optional)

1. Öffne das Terminal.
2. Wechsle in den Ordner der App: `cd ~/Downloads/rezepte-app` (bzw. dorthin, wo du ihn entpackt hast).
3. Gib `python3 -m http.server 8000` ein.
4. Öffne im Browser `http://localhost:8000`.

---

## 1. Supabase einrichten (Datenbank, Login, Fotos)

1. Gehe auf **supabase.com** → «Start your project» und registriere dich, z. B. mit deinem GitHub-Konto aus Schritt 2 oder per E-Mail.
2. Klicke auf **New project**:
   - Name: `rezepte`
   - Datenbank-Passwort: Wähle eines und notiere es dir. In der App brauchst du es nicht.
   - Region: **Central EU (Frankfurt)** oder **Zurich**, falls angeboten
   - Plan: **Free**
3. Warte, bis das Projekt bereit ist (1–2 Minuten).
4. Links auf **SQL Editor** → **New query**. Füge den gesamten Inhalt der Datei `supabase/schema.sql` ein und klicke **Run**. Es sollte «Success» erscheinen.
5. Links auf **Edge Functions** → **Deploy a new function** → **Via Editor**:
   - Name: `import-recipe`. Der Name muss genau so lauten.
   - Ersetze den Beispielcode durch den Inhalt von `supabase/functions/import-recipe/index.ts`.
   - Klicke **Deploy function**. Die Einstellung «Verify JWT» bleibt **an**.
6. Links auf **Project Settings** → **API Keys** (bzw. **API**). Kopiere:
   - die **Project URL** (sieht aus wie `https://abcdefgh.supabase.co`)
   - den **publishable key** (beginnt mit `sb_publishable_…`) oder, bei älteren Projekten, den **anon public** key

   ⚠️ Den **secret** bzw. **service_role** key niemals verwenden!
7. Öffne die Datei `config.js` in einem Texteditor (z. B. TextEdit: Rechtsklick → Öffnen mit → TextEdit). Setze die beiden Werte ein und speichere.

### Bestätigungs-Mail

Supabase schickt bei der Registrierung eine Bestätigungs-Mail. Damit der Link in der Mail zurück zur App führt, gehst du nach Schritt 2 auf **Authentication** → **URL Configuration** und trägst bei **Site URL** die Adresse deiner App ein (z. B. `https://deinname.github.io/rezepte/`).

---

## 2. App online stellen (GitHub Pages)

1. Erstelle ein kostenloses Konto auf **github.com**.
2. Oben rechts **+** → **New repository**:
   - Name: `rezepte`
   - **Public** wählen, denn GitHub Pages ist nur für öffentliche Repositories gratis. Das ist unbedenklich: Öffentlich ist nur der App-Code. Eure Rezepte liegen geschützt in Supabase und sind nur nach dem Login sichtbar.
   - Klicke **Create repository**.
3. Klicke auf «uploading an existing file». Ziehe den **Inhalt** des Ordners `rezepte-app` hinein, also `index.html`, `config.js`, die Ordner `js`, `icons` usw., nicht den Ordner selbst. Den Ordner `supabase` kannst du weglassen. Danach **Commit changes**.
4. Gehe zu **Settings** → **Pages**:
   - Source: **Deploy from a branch**
   - Branch: **main**, Ordner **/ (root)**
   - **Save**
5. Nach 1–2 Minuten ist die App erreichbar unter `https://DEIN-GITHUB-NAME.github.io/rezepte/`.

---

## 3. Konten erstellen und abschliessen

*(Später weitere Personen dazunehmen: Registrierung kurz wieder einschalten. Achtung, alle Konten teilen sich dieselbe Sammlung. Für jemanden, der eigene Rezepte will, ist eine eigene Kopie der App mit dieser Anleitung der bessere Weg.)*


1. Öffne die App-Adresse, tippe auf **Neues Konto erstellen** und bestätige die Mail.
2. Deine Freundin macht dasselbe mit ihrer E-Mail-Adresse.
3. **Wichtig:** Sobald ihr beide registriert seid, gehst du in Supabase auf **Authentication** → **Sign In / Providers** (bzw. **Settings**) und schaltest **«Allow new users to sign up»** aus. So kann sich niemand sonst ein Konto anlegen.

---

## 4. Auf dem Handy installieren

**iPhone (Safari):**
1. Öffne die App-Adresse in **Safari**.
2. Tippe auf das Teilen-Symbol (Quadrat mit Pfeil) und wähle **«Zum Home-Bildschirm»**.
3. Öffne die App über das neue Icon und melde dich an.

**Android (Chrome):**
1. Öffne die App-Adresse in **Chrome**.
2. Tippe oben rechts auf **⋮** und wähle **«App installieren»** bzw. **«Zum Startbildschirm hinzufügen»**.
3. Öffne die App über das neue Icon und melde dich an.

---

## 5. Rezepte hinzufügen

Tippe in der Rezeptliste auf **+**. Es gibt drei Möglichkeiten:

**🔗 Import Link**
- **Rezept-Webseiten** (Fooby, Betty Bossi, Chefkoch, Swissmilk …): Den Link einfügen (Knopf **📋 Einfügen** neben «Link») und auf **Rezept erkennen** tippen. Zutaten, Schritte, Portionen und Bild kommen meist vollständig.
- **Instagram:** Link einfügen und **zusätzlich den Beschreibungstext** (Text im Beitrag lange antippen → kopieren → **📋 Einfügen** neben «Text»). Instagram gibt den Text oft nicht automatisch heraus.
- **Android:** In Instagram auf **Teilen** tippen und **Rezepte** wählen, dann öffnet sich der Import direkt.

**📷 Import Foto** (Kochbuch, handgeschriebene Rezepte)
- **Foto aufnehmen oder wählen.** Das Foto erscheint gross in der App.
- **Schritt 1 – Text im Foto markieren und kopieren:**
  - iPhone: Finger auf den Text im Foto halten, bis er markiert ist → **«Alle auswählen»** → **«Kopieren»**. Das ist die Texterkennung des iPhones (Live Text), keine KI.
  - Android: Foto gedrückt halten → **«Mit Google Lens suchen»** → **«Text»** → **«Alles auswählen»** → **«Kopieren»**.
- **Schritt 2 – übernehmen:** Auf **«✓ Text übernehmen»** tippen. Der Text wird ins Textfeld eingefügt, und die Rezept-Erkennung startet. Auf Android passiert das nach der Rückkehr aus Lens meist automatisch.
- Das Foto wird als Rezeptbild gespeichert.

**✏️ Neu:** Ein leeres Formular, um das Rezept von Hand einzutippen.

**Rezeptbild aus dem Web:** Im Formular auf das Foto-Feld tippen und **🌐 Bild aus dem Web** wählen (daneben gibt es «Foto aufnehmen» und «Fotomediathek oder Datei»). Dort kannst du im Browser nach Bildern suchen (mit dem Rezepttitel), ein Bild gedrückt halten und **«Kopieren»** oder **«Link kopieren»** wählen und in der App **📋 Kopiertes Bild einfügen** tippen. Alternativ einen Link zum Bild oder zur Webseite eingeben, dann nimmt die App das Vorschaubild der Seite. Bitte nur Bilder für euren privaten Gebrauch übernehmen.

Nach dem Erkennen siehst du immer zuerst das Formular. Dort kannst du alles prüfen, Kategorien wählen und speichern.

---

## 6. Bring! verbinden (Einkaufsliste)

Damit die App Zutaten direkt in eure gemeinsame Bring!-Liste schreiben kann:

1. Supabase → **Edge Functions** → **Deploy a new function** → **Via Editor**:
   - Name: `bring`. Der Name muss genau so lauten.
   - Ersetze den Beispielcode durch den Inhalt von `supabase/functions/bring/index.ts`.
   - Klicke **Deploy function**. «Verify JWT» bleibt **an**.
2. Supabase → **Edge Functions** → **Secrets** und dort diese Einträge hinzufügen:
   - `BRING_EMAIL`: die E-Mail-Adresse eures Bring!-Kontos
   - `BRING_PASSWORD`: das Passwort eures Bring!-Kontos
   - `BRING_LIST_NAME` (optional): der genaue Name eurer gemeinsamen Liste, z. B. `Zuhause`. Ohne diesen Eintrag wird die Standardliste des Kontos verwendet.

Das Passwort liegt nur verschlüsselt in Supabase. Es steht nicht in der App und nicht auf GitHub.

**Anmeldung mit Google oder Apple:** Falls du dich bei Bring! nur so anmeldest, hast du kein Bring!-Passwort. Dann in Bring! über «Passwort vergessen» eines für deine E-Mail-Adresse setzen.

**So benutzt ihr es:** Rezept öffnen → Portionen einstellen → **🛒 Zu Bring! hinzufügen** → abwählen, was ihr schon habt → **Artikel hinzufügen**. Die Mengen stehen in Bring! als Beschreibung beim Artikel.

**Wichtig:** Bring! bietet für Privatpersonen keine offizielle Schnittstelle. Die App nutzt dieselbe inoffizielle Schnittstelle wie z. B. Home Assistant. Ändert Bring! daran etwas, kann die Funktion ausfallen. Sag mir dann Bescheid, dann passen wir sie an.

---

## 7. Neue Funktionen (Runde 1)

**Hast du die Datenbank schon früher eingerichtet?** Dann im Supabase-**SQL Editor** den kompletten Inhalt von `supabase/schema.sql` noch einmal einfügen und **Run** klicken. Bestehende Rezepte bleiben erhalten, es kommen nur die neuen Tabellen und Felder dazu.

- **Wochenplan** (Tab unten): Jeder Tag lässt sich mit einem Tipp auf- und zuklappen. Zugeklappt zeigt er, was geplant ist. Mit **＋** legst du Rezepte auf einen Tag und stellst mit **− / +** die Portionen ein. Über **🛒 Einkauf für diese Woche** werden alle Zutaten zusammengezählt und an Bring! geschickt, z. B. ergeben 1 Zwiebel + 1 Zwiebel «2». Im Rezept selbst kannst du über **📅 Planen** direkt einen Tag wählen.
- **Kochmodus:** Im Rezept auf **👩‍🍳 Kochmodus** tippen. Du siehst einen Schritt pro Bildschirm, wischst oder tippst auf **Weiter**, und der Bildschirm bleibt an.
- **Timer:** Zeitangaben wie «20 Min.» sind antippbar und starten einen Timer. Die Timer laufen oben weiter, auch wenn du die Seite wechselst. Am Ende piepst es, auf Android vibriert das Handy, und die App sagt den Timer an. Wichtig: Die App muss dafür offen bleiben. Bei gesperrtem Handy meldet sich der Timer erst beim Entsperren.
- **Vorlesen:** **🔊** liest den aktuellen Schritt vor. Mit «Jeden Schritt automatisch vorlesen» liest die App bei jedem Weiterblättern vor.
- **Wer hat's hinzugefügt?:** Trag unter **Mehr** → **Dein Name** deinen Namen ein. Neue Rezepte zeigen dann, wer sie gespeichert hat. Rezepte, die der andere neu hinzugefügt hat, sind mit **Neu** markiert, bis du sie geöffnet hast.
- **Passt dazu:** Beim Bearbeiten unter **Passt dazu** → **＋ Rezept verknüpfen** wählen, z. B. Curry ↔ Jasminreis. Die Verknüpfung erscheint in beiden Rezepten.

---

## 8. Neue Funktionen (Runde 2)

**Datenbank schon eingerichtet?** Dann `supabase/schema.sql` noch einmal komplett im SQL Editor ausführen. Damit kommt die Tabelle für das Kochtagebuch dazu, bestehende Daten bleiben erhalten.

- **Kochtagebuch:** Im Rezept auf **✓ Gekocht** tippen und Datum, Sterne und Notiz eintragen. Das geht auch am Ende des Kochmodus. Das Rezept zeigt danach, wie oft und wann es zuletzt gekocht wurde und wie es im Schnitt bewertet ist.
- **Sortieren:** In der Rezeptliste kannst du nach «Neueste zuerst», «A–Z», «Lange nicht gekocht» oder «Beste Bewertung» sortieren.
- **🎲 Zufallsvorschlag:** Der Würfel oben rechts in der Rezeptliste schlägt ein Rezept vor. Er berücksichtigt die gewählte Kategorie und die Suche, und lange nicht Gekochtes kommt häufiger dran.
- **🥕 Was habe ich zuhause?:** Gib Zutaten ein, die du hast, und die App zeigt die passendsten Rezepte zuerst.
- **Einheiten umrechnen:** Englische Rezepte mit cups, oz, lb oder °F werden automatisch in dl, g und °C angezeigt. Mit «Original zeigen» siehst du die ursprünglichen Angaben. Unter **Mehr** lässt sich die Umrechnung ausschalten. Hinweis: Umgerechnet werden nur die Einheiten. Die Wörter selbst («flour», «sugar») bleiben auf Englisch.
- **Teilen ↗:** Im Rezept oben rechts. Das Rezept lässt sich **als Text** teilen (z. B. WhatsApp) oder **als Bild**, ein schön gestaltetes Rezeptkärtchen mit Foto. Geteilt wird jeweils mit der aktuell eingestellten Portionenzahl.

---

## 9. Automatische Übersetzung

Rezepte auf Englisch, Französisch, Italienisch oder Spanisch werden **beim Import automatisch ins Deutsche übersetzt**. Mengen und Einheiten rechnet die App dabei vorher ins metrische System um, z. B. «2 cups flour» → «4¾ dl Mehl». In der Beschreibung steht danach «(Automatisch übersetzt aus dem Englischen)».

- Bereits gespeicherte fremdsprachige Rezepte zeigen den Hinweis **«🌐 Auf Deutsch übersetzen»**.
- Die Übersetzung macht der Gratis-Dienst **MyMemory**, ohne Konto und ohne Einrichtung. Pro Tag sind 5'000 Zeichen frei, das reicht für etwa 2–4 Rezepte. Trägst du unter **Mehr** eine E-Mail-Adresse ein, steigt das Limit auf 50'000 Zeichen pro Tag. Die Adresse wird dafür an MyMemory übermittelt.
- Maschinelle Übersetzungen sind nicht immer perfekt. Kurz drüberschauen lohnt sich, gerade bei Fachbegriffen.
- Ist das Tageslimit erreicht, bleibt das Rezept im Original, und du kannst es später übersetzen.

---

## Gut zu wissen

- **Supabase pausiert** Gratis-Projekte, wenn sie eine Woche lang gar nicht genutzt werden. Dann einfach im Supabase-Dashboard auf «Restore» klicken. Es geht nichts verloren.
- **Backup:** In der App unter **⋯** → **Backup herunterladen** speicherst du alle Rezepte als Datei. Ab und zu machen lohnt sich.
- **Fotos** werden automatisch verkleinert. 1 GB Gratis-Speicher reicht für mehrere tausend Rezepte.
- **App aktualisieren:** Wenn du später Dateien änderst, lädst du sie erneut auf GitHub hoch und erhöhst in `sw.js` die Zahl bei `rezepte-v6`, also auf `rezepte-v7` usw. Danach die App einmal schliessen und neu öffnen.
