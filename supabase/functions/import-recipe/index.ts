// Supabase Edge Function "import-recipe"
// Holt eine Webseite (Rezept-Seite oder Instagram-Beitrag) und liefert
// die Rezeptdaten zurück. Läuft auf dem Server, weil der Browser fremde
// Seiten aus Sicherheitsgründen (CORS) nicht direkt lesen darf.
//
// Aufruf aus der App: supabase.functions.invoke('import-recipe', { body: { url } })
// Nur angemeldete Personen können die Funktion nutzen ("Verify JWT" aktiv lassen).

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function stripTags(s: string): string {
  return decodeEntities(String(s).replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")).trim();
}

function meta(html: string, prop: string): string | null {
  const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']*)["']`, "i");
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${prop}["']`, "i");
  const m = html.match(re1) || html.match(re2);
  return m ? decodeEntities(m[1]) : null;
}

// ISO-8601-Dauer (z. B. PT1H30M) -> Minuten
function isoMinutes(d?: string): number | null {
  if (!d || typeof d !== "string") return null;
  const m = d.match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?/i);
  if (!m) return null;
  const mins = (+(m[1] || 0)) * 1440 + (+(m[2] || 0)) * 60 + (+(m[3] || 0));
  return mins || null;
}

function findRecipe(node: any): any | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const n of node) {
      const r = findRecipe(n);
      if (r) return r;
    }
    return null;
  }
  const t = node["@type"];
  if (t === "Recipe" || (Array.isArray(t) && t.includes("Recipe"))) return node;
  if (node["@graph"]) return findRecipe(node["@graph"]);
  if (node.mainEntity) return findRecipe(node.mainEntity);
  return null;
}

function instructionsToText(ins: any): string {
  if (!ins) return "";
  if (typeof ins === "string") return stripTags(ins);
  if (Array.isArray(ins)) {
    return ins
      .map((s) => {
        if (typeof s === "string") return stripTags(s);
        if (s["@type"] === "HowToSection") {
          const head = s.name ? `${stripTags(s.name)}:\n` : "";
          return head + instructionsToText(s.itemListElement);
        }
        return stripTags(s.text || s.name || "");
      })
      .filter(Boolean)
      .join("\n");
  }
  if (typeof ins === "object") return stripTags(ins.text || "");
  return "";
}

function pickImage(img: any): string | null {
  if (!img) return null;
  if (typeof img === "string") return img;
  if (Array.isArray(img)) return pickImage(img[0]);
  return img.url || img.contentUrl || null;
}

function parseYield(y: any): number | null {
  const s = Array.isArray(y) ? y.join(" ") : String(y ?? "");
  const m = s.match(/\d+/);
  return m ? parseInt(m[0], 10) : null;
}

async function fetchImageBase64(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA } });
    if (!res.ok) return null;
    const type = res.headers.get("content-type") || "image/jpeg";
    if (!type.startsWith("image/")) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length > 6_000_000) return null; // zu gross
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) {
      bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    }
    return `data:${type};base64,${btoa(bin)}`;
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Nur POST erlaubt" }, 405);

  let url: string;
  try {
    ({ url } = await req.json());
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) throw new Error();
  } catch {
    return json({ error: "Ungültiger Link" }, 400);
  }

  let html = "";
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, "Accept-Language": "de-CH,de;q=0.9,en;q=0.8" },
      redirect: "follow",
    });
    html = await res.text();
  } catch {
    return json({ error: "Seite konnte nicht geladen werden" }, 502);
  }

  // 1) Strukturierte Rezeptdaten (schema.org/Recipe) – die meisten Rezeptseiten
  const blocks = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)];
  for (const b of blocks) {
    try {
      const data = JSON.parse(b[1].trim());
      const r = findRecipe(data);
      if (r) {
        const imageUrl = pickImage(r.image);
        return json({
          kind: "recipe",
          title: stripTags(r.name || ""),
          description: stripTags(r.description || ""),
          ingredients: (r.recipeIngredient || r.ingredients || []).map(stripTags).join("\n"),
          steps: instructionsToText(r.recipeInstructions),
          servings: parseYield(r.recipeYield),
          total_minutes: isoMinutes(r.totalTime) ?? (((isoMinutes(r.prepTime) || 0) + (isoMinutes(r.cookTime) || 0)) || null),
          source_url: url,
          imageUrl,
          imageData: imageUrl ? await fetchImageBase64(imageUrl) : null,
        });
      }
    } catch { /* nächsten Block probieren */ }
  }

  // 2) Fallback: Vorschau-Daten (z. B. Instagram-Beschreibung)
  const title = meta(html, "og:title") || stripTags(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "");
  const text = meta(html, "og:description") || meta(html, "description") || "";
  const imageUrl = meta(html, "og:image");
  if (!text && !title) {
    return json({ error: "Keine Rezeptdaten gefunden. Bitte Beschreibungstext kopieren und einfügen." }, 422);
  }
  return json({
    kind: "text",
    title,
    text,
    source_url: url,
    imageUrl,
    imageData: imageUrl ? await fetchImageBase64(imageUrl) : null,
  });
});
