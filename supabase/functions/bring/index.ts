// Supabase Edge Function "bring"
// Fügt Zutaten direkt in eure Bring!-Einkaufsliste ein.
//
// Benötigte Secrets (Supabase → Edge Functions → Secrets):
//   BRING_EMAIL      E-Mail eures Bring!-Kontos
//   BRING_PASSWORD   Passwort eures Bring!-Kontos
//   BRING_LIST_NAME  (optional) Name der Liste, z. B. "Zuhause".
//                    Ohne Angabe wird die Standardliste des Kontos verwendet.
//
// Hinweis: Bring! hat keine offizielle Schnittstelle für Privatpersonen.
// Diese Funktion nutzt dieselbe inoffizielle Schnittstelle wie z. B. Home Assistant.
// Ändert Bring! etwas, kann sie aufhören zu funktionieren.
//
// Nur angemeldete Personen der Rezepte-App können sie aufrufen ("Verify JWT" an lassen).

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const BASE = "https://api.getbring.com/rest/";
const BRING_HEADERS = {
  "X-BRING-API-KEY": "cof4Nc6D8saplXjE3h3HXqHH8m7VU2i1Gs0g85Sp",
  "X-BRING-CLIENT": "android",
  "X-BRING-APPLICATION": "bring",
  "X-BRING-COUNTRY": "CH",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Nur POST erlaubt" }, 405);

  // Leerzeichen und versehentliche Anführungszeichen entfernen
  const clean = (v?: string) => (v || "").trim().replace(/^["'«»“”]+|["'«»“”]+$/g, "").trim();
  const email = clean(Deno.env.get("BRING_EMAIL"));
  const password = clean(Deno.env.get("BRING_PASSWORD"));
  const listName = clean(Deno.env.get("BRING_LIST_NAME"));
  console.log(`secrets: email=${email ? email.replace(/^(.).*(@.*)$/, "$1***$2") : "-"} pwLen=${password.length} list=${listName || "(Standard)"}`);
  if (!email || !password) {
    return json({ error: "Bring! ist noch nicht eingerichtet (BRING_EMAIL / BRING_PASSWORD fehlen in den Supabase-Secrets)." }, 500);
  }

  // Eingabe prüfen
  let items: { name: string; spec?: string }[];
  try {
    ({ items } = await req.json());
    if (!Array.isArray(items) || !items.length || items.length > 100) throw new Error();
    items = items
      .map((i) => ({ name: String(i.name || "").trim().slice(0, 100), spec: String(i.spec || "").trim().slice(0, 100) }))
      .filter((i) => i.name);
    if (!items.length) throw new Error();
  } catch {
    return json({ error: "Keine gültigen Zutaten übergeben." }, 400);
  }

  // 1) Bei Bring! anmelden
  const authRes = await fetch(BASE + "v2/bringauth", {
    method: "POST",
    headers: { ...BRING_HEADERS, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ email, password }),
  });
  if (!authRes.ok) {
    const body = (await authRes.text()).slice(0, 300);
    console.log(`bring login failed status=${authRes.status} body=${body}`);
    return json({ error: `Anmeldung bei Bring! fehlgeschlagen (Fehler ${authRes.status}). Bitte E-Mail und Passwort in den Supabase-Secrets prüfen.` }, 502);
  }
  const auth = await authRes.json();
  console.log(`bring login ok uuid=${String(auth.uuid).slice(0, 8)} defaultList=${auth.bringListUUID ? "ja" : "nein"}`);
  const headers = {
    ...BRING_HEADERS,
    "X-BRING-USER-UUID": auth.uuid,
    "X-BRING-PUBLIC-USER-UUID": auth.publicUuid || "",
    "Authorization": `Bearer ${auth.access_token}`,
  };

  // 2) Liste bestimmen
  const listsRes = await fetch(`${BASE}bringusers/${auth.uuid}/lists`, { headers });
  const lists: { listUuid: string; name: string }[] = listsRes.ok ? (await listsRes.json()).lists || [] : [];
  console.log(`bring lists status=${listsRes.status} names=${lists.map((l) => l.name).join(" | ")}`);
  let list = listName
    ? lists.find((l) => l.name.toLowerCase() === listName.toLowerCase())
    : lists.find((l) => l.listUuid === auth.bringListUUID) || lists[0];
  if (!list && !listName && auth.bringListUUID) list = { listUuid: auth.bringListUUID, name: "Einkaufsliste" };
  if (!list) {
    return json({
      error: listName
        ? `Liste «${listName}» nicht gefunden. Vorhanden: ${lists.map((l) => l.name).join(", ") || "keine"}.`
        : "Keine Bring!-Liste gefunden.",
    }, 404);
  }

  // 3) Artikel hinzufügen
  const putRes = await fetch(`${BASE}v2/bringlists/${list.listUuid}/items`, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      changes: items.map((i) => ({
        accuracy: "0.0", altitude: "0.0", latitude: "0.0", longitude: "0.0",
        itemId: i.name,
        spec: i.spec,
        uuid: crypto.randomUUID(),
        operation: "TO_PURCHASE",
      })),
      sender: "",
    }),
  });
  if (!putRes.ok) {
    console.log(`bring put failed status=${putRes.status} body=${(await putRes.text()).slice(0, 300)}`);
    return json({ error: `Bring! hat die Artikel abgelehnt (Fehler ${putRes.status}).` }, 502);
  }
  console.log(`bring put ok items=${items.length} list=${list.name}`);

  return json({ added: items.length, list: list.name });
});
