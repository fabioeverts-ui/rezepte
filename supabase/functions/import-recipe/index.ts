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
  // Jedes <meta>-Tag einzeln prüfen; Inhalt darf Apostrophe enthalten
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const p = tag.match(/(?:property|name)\s*=\s*(["'])(.*?)\1/i);
    if (!p || p[2].toLowerCase() !== prop.toLowerCase()) continue;
    const c = tag.match(/content\s*=\s*(["'])([\s\S]*?)\1/i);
    if (c) return decodeEntities(c[2]);
  }
  return null;
}

async function getHtml(url: string, ua = UA): Promise<string> {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": ua, "Accept-Language": "de-CH,de;q=0.9,en;q=0.8", "Accept": "text/html,application/xhtml+xml" },
      redirect: "follow",
    });
    const html = await res.text();
    console.log(`fetch ${new URL(url).pathname} ua=${ua.slice(0, 20)} status=${res.status} len=${html.length}`);
    return html;
  } catch (e) {
    console.log(`fetch failed ${url}: ${e}`);
    return "";
  }
}

// ---------- Instagram ----------
function igShortcode(url: string): string | null {
  const m = url.match(/instagram\.com\/(?:[\w.]+\/)?(?:p|reel|reels|tv)\/([\w-]+)/i);
  return m ? m[1] : null;
}

function jsonStr(s: string): string {
  try { return JSON.parse(`"${s}"`); } catch { return s; }
}

// Holt Bildunterschrift und Bild über mehrere Wege und nimmt das beste Ergebnis
async function instagram(url: string) {
  const code = igShortcode(url);
  const results: { text: string; image: string | null; via: string }[] = [];

  if (code) {
    // 1) Einbettungsansicht (ohne Login erreichbar)
    const embed = await getHtml(`https://www.instagram.com/p/${code}/embed/captioned/`);
    let text = "";
    const j = embed.match(/"edge_media_to_caption"\s*:\s*\{\s*"edges"\s*:\s*\[\s*\{\s*"node"\s*:\s*\{\s*"text"\s*:\s*"((?:\\.|[^"\\])*)"/);
    if (j) text = jsonStr(j[1]);
    if (!text) {
      const c = embed.match(/<div class="Caption"[^>]*>([\s\S]*?)<div class="CaptionComments"/i);
      if (c) text = stripTags(c[1].replace(/<a[^>]*class="CaptionUsername"[^>]*>[\s\S]*?<\/a>/i, ""));
    }
    if (!text) {
      const c2 = embed.match(/\\"caption\\":\{[^}]*?\\"text\\":\\"((?:\\\\.|[^"\\])*)\\"/);
      if (c2) text = jsonStr(jsonStr(c2[1]));
    }
    let image: string | null = null;
    const im = embed.match(/class="EmbeddedMediaImage"[^>]*src="([^"]+)"/i) || embed.match(/"display_url"\s*:\s*"([^"]+)"/);
    if (im) image = decodeEntities(jsonStr(im[1]));
    results.push({ text, image, via: "embed" });
  }

  // 2) Öffentliche Vorschau-Daten der Seite (falls Instagram sie ausliefert)
  {
    const html = await getHtml(url);
    let text = meta(html, "og:description") || meta(html, "description") || "";
    // "123 likes, 4 comments - user on 1. Mai: "Text"" -> nur den Text
    const q = text.match(/:\s*["“]([\s\S]*)["”]\.?\s*$/);
    if (q) text = q[1];
    results.push({ text, image: meta(html, "og:image"), via: "og" });
  }

  results.forEach((r) => console.log(`instagram via=${r.via} text=${r.text.length} image=${!!r.image}`));
  const best = results.reduce((a, b) => (b.text.length > a.text.length ? b : a), { text: "", image: null, via: "-" });
  const image = best.image || results.find((r) => r.image)?.image || null;
  return { text: best.text.trim(), image };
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
          const nm = stripTags(s.name || "");
          const generic = /^(zubereitung|anleitung|instructions?|directions|method|preparation)$/i.test(nm);
          const head = nm && !generic && ins.length > 1 ? `${nm}:\n` : "";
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

// Alle Knoten mit @id sammeln (für Verweise wie {"@id": "...#primaryimage"})
const idIndex = new Map<string, any>();
function indexIds(n: any) {
  if (!n || typeof n !== "object") return;
  if (Array.isArray(n)) return n.forEach(indexIds);
  if (typeof n["@id"] === "string" && Object.keys(n).length > 1) idIndex.set(n["@id"], n);
  Object.values(n).forEach(indexIds);
}

function pickImage(img: any): string | null {
  if (!img) return null;
  if (typeof img === "string") return /^https?:/.test(img) && !img.includes("#") ? img : null;
  if (Array.isArray(img)) { for (const i of img) { const r = pickImage(i); if (r) return r; } return null; }
  if (img.url || img.contentUrl) return img.url || img.contentUrl;
  if (img["@id"] && idIndex.has(img["@id"])) return pickImage({ ...idIndex.get(img["@id"]), "@id": undefined });
  return null;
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
  let imageOnly = false;
  try {
    const body = await req.json();
    url = body.url || body.imageUrl;
    imageOnly = !!body.imageUrl;
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) throw new Error();
  } catch {
    return json({ error: "Ungültiger Link" }, 400);
  }

  // Nur ein Bild holen (Rezeptbild aus dem Web): direkt als Bild, sonst Vorschaubild der Seite
  if (imageOnly) {
    let imageData = await fetchImageBase64(url);
    if (!imageData) {
      const page = await getHtml(url);
      const og = meta(page, "og:image") || meta(page, "twitter:image");
      if (og) imageData = await fetchImageBase64(new URL(og, url).href);
    }
    return imageData ? json({ imageData }) : json({ error: "Unter diesem Link wurde kein Bild gefunden." }, 422);
  }

  // Instagram: eigener Weg
  if (/instagram\.com/i.test(url)) {
    const ig = await instagram(url);
    if (!ig.text && !ig.image) {
      return json({ error: "Instagram gibt den Beitrag nicht heraus. Bitte den Beschreibungstext kopieren und unten einfügen – zusammen mit dem Link wird dann das Bild geholt." }, 422);
    }
    return json({
      kind: "text",
      title: "",
      text: ig.text,
      source_url: url,
      imageUrl: ig.image,
      imageData: ig.image ? await fetchImageBase64(ig.image) : null,
    });
  }

  const html = await getHtml(url);
  if (!html) return json({ error: "Seite konnte nicht geladen werden" }, 502);

  // 1) Strukturierte Rezeptdaten (schema.org/Recipe) – die meisten Rezeptseiten
  const blocks = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)];
  for (const b of blocks) {
    try {
      const data = JSON.parse(b[1].trim());
      const r = findRecipe(data);
      if (r) {
        idIndex.clear(); indexIds(data);
        const imageUrl = pickImage(r.image) || meta(html, "og:image");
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
