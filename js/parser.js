// Erkennt Rezepte aus freiem Text (z. B. Instagram-Beschreibung)
// und rechnet Zutatenmengen auf andere Portionen um.

const ING_HEAD = /^[^\p{L}\d]*(zutaten|ingredients?|du brauchst|ihr braucht|was du brauchst|das brauchst du|einkaufsliste|ingrédients|ingredienti)\b/iu;
const STEP_HEAD = /^[^\p{L}\d]*(zubereitung|anleitung|so geht'?s|so gehts|und so geht'?s|schritte|vorgehen|instructions?|method|directions|preparation|steps|how to|préparation|preparazione)\b/iu;
const BULLET = /^[\s\p{Extended_Pictographic}️‍⃣\-–—•*▪◦·✔✓☑►▶➡→>]+/u;
const KEYCAP_NUM = /^\s*\d️?⃣\s*/u;
const STEP_NUM = /^\s*(?:schritt|step)?\s*\d{1,2}\s*[.):\-–]\s+/iu;
const UNIT = /^(?:\d+\s+)?(?:[\d½¼¾⅓⅔⅛.,\/\-–\s]+)\s*(?:g|gr|kg|mg|ml|cl|dl|l|el|tl|msp|prise|prisen|pr|stk|stück|bund|dose|dosen|pck|pkg|päckchen|packung|becher|tasse|tassen|cup|cups|tbsp|tsp|oz|lb|zehe|zehen|scheibe|scheiben|zweig|zweige|handvoll|stange|stangen|essl|esslöffel|teel|teelöffel|kfl|kl|kaffeelöffel|b|btl|beutel|glas|würfel|blatt|blätter)\b/iu;

function cleanCaption(raw) {
  let t = String(raw || '').replace(/\r/g, '');
  // Instagram-Vorschau: '123 likes, 4 comments - user on 1. Mai 2025: "…".'
  t = t.replace(/^[\s\S]{0,200}?\b(?:likes?|gefällt|mal gefällt|comments?|kommentare)[\s\S]{0,200}?:\s*["“]/i, '');
  t = t.replace(/^[^\n]{0,120}\bon Instagram:\s*["“]/i, '');
  t = t.replace(/["”]\.?\s*$/, '');
  return t.trim();
}

function stripBullet(line) {
  return line.replace(KEYCAP_NUM, '').replace(BULLET, '').trim();
}

function stripStepNum(line) {
  return stripBullet(line.replace(KEYCAP_NUM, '').replace(STEP_NUM, ''));
}

function looksLikeIngredient(line) {
  const s = stripBullet(line);
  if (!s || s.length > 80) return false;
  if (UNIT.test(s)) return true;
  // Zahl + Wort ("2 Eier", "1 gehäufter Kaffeelöffel"), aber nicht "6x"
  if (/^[\d½¼¾⅓⅔⅛][\d½¼¾⅓⅔⅛.,\/\s\-–]*\s*\p{L}{2,}/u.test(s) && s.length < 50) return true;
  if (/^(?:etwas|wenig|nach belieben|salz|pfeffer|öl)\b/i.test(s) && s.length < 40) return true;
  return false;
}

// ---------- Hilfen für zeilenweise erkannten Text (Foto / Texterkennung) ----------

const DIG = /[\d½¼¾⅓⅔⅛]/;
const startsLower = l => /^\p{Ll}/u.test(l);

// Kurze Anweisung zwischen Zutaten, z. B. "steifschlagen", "→ beigeben", "und beigeben"
function isAction(line) {
  const t = line.replace(/^\s*(?:→|->|=>|—|–|-)\s*/, '').trim();
  if (!t || DIG.test(t)) return false;
  const words = t.split(/\s+/);
  if (words.length > 4) return false;
  const last = words[words.length - 1].replace(/[.!,;]+$/, '');
  return /^\p{Ll}/u.test(t) && /^\p{Ll}+en$/u.test(last);
}
const cleanAction = l => l.replace(/^\s*(?:→|->|=>|—|–|-)\s*/, '').replace(/[.!]+$/, '').trim();

// Gehört diese Zeile noch zur vorherigen Zutat (Zeilenumbruch)?
function isContinuation(line, prev) {
  if (!prev || looksLikeIngredient(line) || isAction(line)) return false;
  if (/^[(\[]/.test(line)) return true;
  if (/^(oder|und|or|and)\b/i.test(line)) return true;
  if (/[,\-–]\s*$/.test(prev) || /\b(und|oder|mit|aus|in|nach)\s*$/i.test(prev)) return true;
  if ((prev.match(/\(/g) || []).length > (prev.match(/\)/g) || []).length) return true;
  if (startsLower(line) && line.length <= 40) return true;
  if (/^\p{Lu}\p{Ll}+$/u.test(line) && /(löffel|essl\.?|kfl\.?|tl\.?|el\.?|teel\.?|gehäufter|gestrichener)\s*$/i.test(prev)) return true;
  return false;
}

// Zwischentitel ohne Doppelpunkt, z. B. "Kräutersalsa" vor weiteren Zutaten
function isSubheading(line, next) {
  return !!next && !DIG.test(line) && line.split(/\s+/).length <= 4 && /^\p{Lu}/u.test(line)
    && !/[.!?]$/.test(line) && looksLikeIngredient(next);
}

function joinLine(prev, line) {
  if (/\p{L}[-‐]$/u.test(prev) && startsLower(line)) return prev.replace(/[-‐]$/, '') + line;   // Trennstrich
  return prev + ' ' + line;
}

// Umgebrochene Zeilen zu Sätzen/Absätzen zusammenfügen
function joinWrapped(lines) {
  const out = [];
  for (const l of lines) {
    const prev = out[out.length - 1];
    const join = prev && !/[.!?:]$/.test(prev) && (
      /\p{L}[-‐]$/u.test(prev) || /,$/.test(prev) ||
      (prev.length >= 45 && (startsLower(l) || /^\d/.test(l) || /\s\p{Ll}+$/u.test(prev))));
    if (join) out[out.length - 1] = joinLine(prev, l) + (isAction(l) && !/[.!?]$/.test(l) ? '.' : '');
    else out.push(l);
  }
  return out;
}

function mergeIngredientLines(ing) {
  const out = [];
  ing.forEach((l, i) => {
    if (out.length && !/:\s*$/.test(out[out.length - 1]) && isContinuation(l, out[out.length - 1])) {
      out[out.length - 1] = joinLine(out[out.length - 1], l);
    } else if (!/:\s*$/.test(l) && isSubheading(l, ing[i + 1]) && out.length) out.push(l.replace(/\s*$/, ':'));
    else out.push(l);
  });
  return out;
}

const nameOf = l => splitIngredient(l).name.split(/\s*[(,]|\s+oder\s+/)[0].trim();
const listDe = a => a.length > 1 ? a.slice(0, -1).join(', ') + ' und ' + a[a.length - 1] : a[0] || '';

// Text ohne Überschriften Zeile für Zeile einordnen
function structureLines(lines) {
  const head = [], ing = [], steps = [];
  let zone = 'head', group = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (zone !== 'steps' && looksLikeIngredient(line)) { ing.push(line); group.push(ing.length - 1); zone = 'ing'; continue; }
    if (zone === 'ing') {
      const last = ing[ing.length - 1];
      if (!/:\s*$/.test(last) && isContinuation(line, last)) { ing[ing.length - 1] = joinLine(last, line); continue; }
      if (isSubheading(line, lines[i + 1])) { ing.push(line + ':'); continue; }
      if (isAction(line)) {
        let act = cleanAction(line);
        while (i + 1 < lines.length && isAction(lines[i + 1])) {
          const n = cleanAction(lines[++i]);
          act += (/^(und|oder)\b/.test(n) ? ' ' : ', ') + n;
        }
        const names = group.map(k => nameOf(ing[k])).filter(Boolean);
        steps.push(names.length ? `${listDe(names)} ${act}.` : act.charAt(0).toUpperCase() + act.slice(1) + '.');
        group = [];
        continue;
      }
      zone = 'steps';
    }
    if (zone === 'head') head.push(line); else steps.push(line);
  }
  return { head, ing, steps };
}

function findServings(text) {
  const m = text.match(/(?:für|for|ergibt|makes|serves|portionen:?|servings:?)\s*(\d{1,2})\s*(?:personen|portionen|pers\.?|servings|people|stück|stk)?/i)
    || text.match(/\b(\d{1,2})\s*(?:personen|portionen|servings|people)\b/i);
  return m ? parseInt(m[1], 10) : null;
}

function findMinutes(lines) {
  for (const l of lines) {
    if (!/(zeit|dauer|time|total|gesamt|insgesamt|fertig in|ready in)/i.test(l)) continue;
    let mins = 0;
    const h = l.match(/(\d+(?:[.,]\d+)?)\s*(?:std\.?|stunden?|h|hours?)\b/i);
    const m = l.match(/(\d+)\s*(?:min\.?|minuten|minutes|mins?)\b/i);
    if (h) mins += Math.round(parseFloat(h[1].replace(',', '.')) * 60);
    if (m) mins += parseInt(m[1], 10);
    if (mins) return mins;
  }
  return null;
}

function cleanTitle(s) {
  return String(s || '')
    .replace(/#[\p{L}\d_]+/gu, '')
    .replace(/^[\s\p{Extended_Pictographic}️‍\-–—•*:|]+/u, '')
    .replace(/[\s\p{Extended_Pictographic}️‍\-–—•*:|]+$/u, '')
    .trim()
    .slice(0, 90);
}

export function parseRecipeText(raw) {
  const text = cleanCaption(raw);
  const tags = [...new Set((text.match(/#[\p{L}\d_]+/gu) || []).map(t => t.slice(1).toLowerCase()))].slice(0, 8);

  let lines = text.split('\n')
    .map(l => l.replace(/(?:\s*#[\p{L}\d_]+)+\s*$/u, '').trim()) // Hashtags am Zeilenende weg
    .filter(l => l && !/^[.•·\-–—_]+$/.test(l));

  const servings = findServings(text);
  const total_minutes = findMinutes(lines);

  let iHead = lines.findIndex(l => ING_HEAD.test(l));
  let sHead = lines.findIndex((l, i) => i > iHead && STEP_HEAD.test(l));

  let head = [], ing = [], steps = [];

  if (iHead >= 0) {
    head = lines.slice(0, iHead);
    const ingEnd = sHead > iHead ? sHead : lines.length;
    ing = lines.slice(iHead + 1, ingEnd);
    if (sHead > iHead) {
      steps = lines.slice(sHead + 1);
    } else {
      // keine Überschrift für die Zubereitung: Zutatenblock endet bei erster Nicht-Zutat (ausser Zwischentitel)
      const cut = ing.findIndex(l => !looksLikeIngredient(l) && !/:\s*$/.test(l) && l.length > 50);
      if (cut >= 0) { steps = ing.slice(cut); ing = ing.slice(0, cut); }
    }
    // Rest der Kopfzeile in der Zutatenüberschrift ("Zutaten für 4 Personen: …")
    const tail = lines[iHead].replace(ING_HEAD, '').replace(/^[^:]*:\s*/, '').trim();
    if (tail && looksLikeIngredient(tail)) ing.unshift(tail);
  } else if (sHead >= 0) {
    const before = lines.slice(0, sHead);
    const firstIng = before.findIndex(looksLikeIngredient);
    head = firstIng >= 0 ? before.slice(0, firstIng) : before;
    ing = firstIng >= 0 ? before.slice(firstIng) : [];
    steps = lines.slice(sHead + 1);
  } else {
    // Ohne Überschriften (z. B. abfotografiertes Rezept): Zeilen einzeln einordnen
    if (lines.some(looksLikeIngredient)) ({ head, ing, steps } = structureLines(lines));
    else { head = lines.slice(0, 1); steps = lines.slice(1); }
  }
  ing = mergeIngredientLines(ing);
  steps = joinWrapped(steps.filter(l => !/^(abbildung|foto|bild)\b.*(seite|rechts|links)/i.test(l) && !/^\d+\s*x$/i.test(l)));

  // Kopfbereich: erste Zeile = Titel (umgebrochene Titel zusammenfügen), Rest = Beschreibung
  if (head.length > 1 && /\s\p{Ll}[\p{L}-]*,?$/u.test(head[0]) && head[1].length <= 50 && !DIG.test(head[1])) {
    head.splice(0, 2, head[0] + ' ' + head[1]);
  }
  const title = cleanTitle(head[0] || lines[0] || '');
  const description = joinWrapped(head.slice(1))
    .map(l => l.replace(/(?:zeit|dauer|time|portionen|servings|personen)\s*:\s*[^.!\n]*[.!]?/gi, '').trim())
    .filter(Boolean)
    .join('\n').trim();

  return {
    title,
    description,
    ingredients: ing.map(stripBullet).filter(Boolean).join('\n'),
    steps: steps.map(stripStepNum).filter(Boolean).map(l => l.charAt(0).toUpperCase() + l.slice(1)).join('\n'),
    servings,
    total_minutes,
    tags,
  };
}

// ---------- Portionen umrechnen ----------

const FRAC = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 0.125 };
const QTY = /^(\d+(?:[.,]\d+)?\s*[½¼¾⅓⅔⅛]|\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:[.,]\d+)?|[½¼¾⅓⅔⅛])(?:\s*[-–]\s*(\d+(?:[.,]\d+)?[½¼¾⅓⅔⅛]?|[½¼¾⅓⅔⅛]))?/;

function toNum(s) {
  s = s.trim();
  const uni = s.match(/^(\d+)?\s*([½¼¾⅓⅔⅛])$/);
  if (uni) return (uni[1] ? +uni[1] : 0) + FRAC[uni[2]];
  const mixed = s.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  if (mixed) return +mixed[1] + mixed[2] / mixed[3];
  const fr = s.match(/^(\d+)\/(\d+)$/);
  if (fr) return fr[1] / fr[2];
  return parseFloat(s.replace(',', '.'));
}

export function formatQty(v) {
  if (!isFinite(v) || v <= 0) return '';
  if (v >= 100) v = Math.round(v / 5) * 5;
  else if (v >= 10) v = Math.round(v);
  else {
    const q = Math.round(v * 4) / 4;
    const whole = Math.floor(q), rest = q - whole;
    const sym = { 0.25: '¼', 0.5: '½', 0.75: '¾' }[rest];
    if (q === 0) return '¼';
    if (sym) return (whole ? whole : '') + sym;
    return String(whole);
  }
  return String(v);
}

export function scaleLine(line, factor) {
  if (factor === 1 || /:\s*$/.test(line)) return line;
  const m = line.match(QTY);
  if (!m) return line;
  const a = toNum(m[1]);
  if (!isFinite(a)) return line;
  let out = formatQty(a * factor);
  if (m[2]) out += '–' + formatQty(toNum(m[2]) * factor);
  return out + line.slice(m[0].length);
}

// ---------- Zutat in Artikel + Menge aufteilen (für Bring!) ----------

const UNITS = 'essl|esslöffel|teel|teelöffel|kfl|kl|kaffeelöffel|btl|g|gr|kg|mg|ml|cl|dl|l|liter|el|tl|msp|prise|prisen|pr|stk|stück|bund|dose|dosen|pck|pkg|päckchen|packung|packungen|becher|tasse|tassen|cup|cups|tbsp|tsp|oz|lb|zehe|zehen|scheibe|scheiben|zweig|zweige|handvoll|stange|stangen|glas|gläser|würfel|blatt|blätter|beutel|kopf|knolle|knollen';
const UNIT_RE = new RegExp(`^(?:${UNITS})\\.?(?=\\s|$)`, 'i');

export function splitIngredient(line) {
  let s = String(line || '').trim();
  let spec = '';
  const m = s.match(QTY);
  if (m) {
    spec = m[0];
    s = s.slice(m[0].length).trim().replace(/^(?:gehäufte[rn]?|gestrichene[rn]?|grosse[rn]?|große[rn]?|kleine[rn]?)\s+(?=\S+\s)/i, a => { spec += ' ' + a.trim(); return ''; });
    const u = s.match(UNIT_RE);
    if (u) { spec += ' ' + u[0]; s = s.slice(u[0].length).trim(); }
  }
  s = s.replace(/^(?:von|vom|of)\s+/i, '');
  const vague = !spec && s.match(/^(etwas|wenig|ein wenig|einige|nach belieben)\s+/i);
  if (vague) { spec = vague[1]; s = s.slice(vague[0].length); }
  // Zusatz in Klammern oder nach Komma zur Menge ("Zwiebel, fein gehackt")
  const note = s.match(/\s*(?:\(([^)]*)\)|,\s*(.+))$/);
  if (note && note.index > 0) {
    s = s.slice(0, note.index).trim();
    spec = [spec, (note[1] || note[2]).trim()].filter(Boolean).join(', ');
  }
  return { name: s || String(line).trim(), spec: spec.trim() };
}

// ---------- Gleiche Zutaten aus mehreren Rezepten zusammenzählen ----------

function parseSpec(spec) {
  if (!spec) return null;
  const m = spec.match(QTY);
  if (!m || m[2]) return null;                       // keine Spannen ("2–3") addieren
  const unit = spec.slice(m[0].length).trim();
  if (unit.includes(',')) return null;               // Zusatz wie "fein gehackt"
  const n = toNum(m[1]);
  return isFinite(n) ? { n, unit, key: unit.toLowerCase().replace(/\.$/, '') } : null;
}

export function mergeItems(items) {
  const map = new Map();
  for (const it of items) {
    const key = it.name.toLowerCase().replace(/\s+/g, ' ').trim();
    const q = parseSpec(it.spec);
    const prev = map.get(key);
    if (!prev) {
      map.set(key, { ...it, _q: q, _parts: it.spec ? [it.spec] : [], _count: 1 });
      continue;
    }
    prev._count++;
    if (it.spec) prev._parts.push(it.spec);
    if (prev._q && q && prev._q.key === q.key) {
      prev._q.n += q.n;
      prev.spec = formatQty(prev._q.n) + (prev._q.unit ? ' ' + prev._q.unit : '');
    } else {
      prev._q = null;
      prev.spec = prev._parts.join(' + ');
    }
  }
  return [...map.values()].map(({ _q, _parts, _count, ...r }) => r);
}

// ---------- Zeitangaben in Schritten erkennen (für Timer) ----------

const TIME_RE = /(\d+(?:[.,]\d+)?)(?:\s*(?:–|-|bis)\s*(\d+(?:[.,]\d+)?))?\s*(Minuten|Minute|Min\.?|Stunden|Stunde|Std\.?|Sekunden|Sek\.?|h)(?![\p{L}])/giu;

export function findTimes(text) {
  const out = [];
  for (const m of String(text).matchAll(TIME_RE)) {
    const v = parseFloat(m[1].replace(',', '.'));
    const u = m[3].toLowerCase();
    const mult = u.startsWith('s') && !u.startsWith('st') ? 1 : (u.startsWith('st') || u === 'h') ? 3600 : 60;
    out.push({ index: m.index, length: m[0].length, text: m[0], seconds: Math.round(v * mult) });
  }
  return out;
}

// Stückzahlen ohne Einheit fürs Einkaufen aufrunden ("2¼" Zwiebeln -> "3")
export function shopRound(item) {
  const m = String(item.spec || '').match(/^(\d+)?\s*([¼½¾])$/);
  if (!m) return item;
  return { ...item, spec: String((m[1] ? +m[1] : 0) + 1) };
}

// ---------- Englische Einheiten -> metrisch ----------

const IMPERIAL = [
  // [Regex für Einheit, Faktor, Zieleinheit]
  [/^(?:fl\.?\s*oz\.?|fluid\s+ounces?)(?![\p{L}])/iu, 30, 'ml'],
  [/^(?:cups?|c\.)(?![\p{L}])/iu, 2.4, 'dl'],
  [/^(?:tablespoons?|tbsps?\.?|tbs\.?|T)(?![\p{L}])/u, 1, 'EL'],
  [/^(?:tablespoons?|tbsps?\.?|tbs\.?)(?![\p{L}])/iu, 1, 'EL'],
  [/^(?:teaspoons?|tsps?\.?|t)(?![\p{L}])/u, 1, 'TL'],
  [/^(?:teaspoons?|tsps?\.?)(?![\p{L}])/iu, 1, 'TL'],
  [/^(?:ounces?|oz\.?)(?![\p{L}])/iu, 28, 'g'],
  [/^(?:pounds?|lbs?\.?)(?![\p{L}])/iu, 454, 'g'],
  [/^(?:pints?|pt\.?)(?![\p{L}])/iu, 4.7, 'dl'],
  [/^(?:quarts?|qt\.?)(?![\p{L}])/iu, 0.95, 'l'],
  [/^(?:sticks?\s+(?:of\s+)?butter)(?![\p{L}])/iu, 113, 'g Butter'],
  [/^(?:inch(?:es)?|in\.)(?![\p{L}])/iu, 2.5, 'cm'],
];

function toMetricQty(v, unit) {
  if (unit === 'g' || unit.startsWith('g ')) return { v, unit };
  if (unit === 'ml' && v >= 100) return { v: v / 100, unit: 'dl' };
  if (unit === 'dl' && v < 0.5) return { v: v * 100, unit: 'ml' };
  if (unit === 'dl' && v >= 10) return { v: v / 10, unit: 'l' };
  return { v, unit };
}

export function convertTemps(text) {
  return String(text).replace(/(\d{3})\s*(?:°\s*F|degrees?\s*F(?:ahrenheit)?|°?F\b)/gi, (_, f) =>
    `${Math.round(((+f - 32) * 5 / 9) / 5) * 5} °C`);
}

export function convertLine(line) {
  let out = convertTemps(line);
  const m = out.match(QTY);
  if (!m) return out;
  const rest = out.slice(m[0].length);
  const lead = rest.match(/^\s*/)[0];
  const after = rest.slice(lead.length);
  for (const [re, f, unit] of IMPERIAL) {
    const u = after.match(re);
    if (!u) continue;
    const conv = (s) => toMetricQty(toNum(s) * f, unit);
    const a = conv(m[1]);
    let q = formatQty(a.v);
    if (m[2]) q += '–' + formatQty(toMetricQty(toNum(m[2]) * f, unit).v);
    return `${q} ${a.unit}${after.slice(u[0].length)}`;
  }
  return out;
}

export function hasImperial(text) {
  const t = String(text);
  if (/\d{3}\s*(?:°\s*F|degrees?\s*F)/i.test(t)) return true;
  return t.split('\n').some(l => convertLine(l.trim()) !== l.trim());
}

// Menge + Einheit vom Rest trennen ("5½ dl flour" -> "5½ dl " + "flour")
export function splitQty(line) {
  const s = String(line || '');
  const lead = s.match(/^\s*/)[0];
  let t = s.slice(lead.length);
  const m = t.match(QTY);
  if (!m) return { prefix: lead, rest: t };
  let prefix = lead + m[0];
  t = t.slice(m[0].length);
  const sp = t.match(/^\s*/)[0];
  t = t.slice(sp.length); prefix += sp;
  const u = t.match(UNIT_RE);
  if (u) {
    prefix += u[0];
    t = t.slice(u[0].length);
    const sp2 = t.match(/^\s*/)[0]; prefix += sp2 || ' '; t = t.slice(sp2.length);
  }
  t = t.replace(/^of\s+/i, '');
  return { prefix, rest: t };
}
