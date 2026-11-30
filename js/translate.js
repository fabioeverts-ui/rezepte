// Spracherkennung und Übersetzung ins Deutsche (MyMemory, gratis, ohne Konto)
import { convertLine, convertTemps, splitQty } from './parser.js';

const STOP = {
  de: ['und', 'der', 'die', 'das', 'mit', 'in', 'den', 'ein', 'eine', 'für', 'zu', 'auf', 'von', 'dem', 'ist', 'nicht', 'oder', 'bis', 'etwas', 'dann', 'minuten', 'zutaten', 'zubereitung', 'salz', 'pfeffer', 'esslöffel', 'teelöffel', 'backen', 'kochen'],
  en: ['and', 'the', 'with', 'of', 'to', 'in', 'a', 'for', 'until', 'into', 'add', 'minutes', 'cup', 'cups', 'salt', 'pepper', 'bake', 'stir', 'mix', 'oven', 'chopped', 'ingredients', 'instructions', 'or', 'over', 'from'],
  fr: ['et', 'le', 'la', 'les', 'de', 'des', 'du', 'avec', 'pour', 'dans', 'un', 'une', 'sel', 'poivre', 'cuire', 'ajouter', 'minutes', 'four', 'ingrédients', 'préparation', 'au', 'sur'],
  it: ['e', 'il', 'la', 'di', 'con', 'per', 'in', 'un', 'una', 'del', 'della', 'sale', 'pepe', 'aggiungere', 'cuocere', 'minuti', 'forno', 'ingredienti', 'preparazione', 'olio', 'al'],
  es: ['y', 'el', 'la', 'de', 'con', 'para', 'en', 'un', 'una', 'del', 'los', 'las', 'sal', 'pimienta', 'añadir', 'cocinar', 'minutos', 'horno', 'ingredientes', 'preparación', 'aceite', 'al'],
};
export const LANG_NAMES = { de: 'Deutsch', en: 'Englisch', fr: 'Französisch', it: 'Italienisch', es: 'Spanisch' };

export function detectLang(text) {
  const words = String(text || '').toLowerCase().match(/[\p{L}]+/gu) || [];
  if (words.length < 6) return 'de';
  const score = {};
  for (const [lang, list] of Object.entries(STOP)) {
    const set = new Set(list);
    score[lang] = words.reduce((n, w) => n + (set.has(w) ? 1 : 0), 0);
  }
  if (/[äöüß]/.test(text)) score.de += 3;
  const best = Object.entries(score).sort((a, b) => b[1] - a[1])[0];
  // Nur übersetzen, wenn eine andere Sprache klar vorne liegt
  return best[0] !== 'de' && best[1] >= 3 && best[1] > score.de * 1.5 ? best[0] : 'de';
}

export function recipeLang(r) {
  return detectLang([r.title, r.ingredients, r.steps].join('\n'));
}

async function mymemory(text, from, email) {
  const u = new URL('https://api.mymemory.translated.net/get');
  u.searchParams.set('q', text);
  u.searchParams.set('langpair', `${from}|de`);
  if (email) u.searchParams.set('de', email);
  const res = await fetch(u);
  const data = await res.json().catch(() => ({}));
  const out = data?.responseData?.translatedText || '';
  if (data.responseStatus !== 200 && data.responseStatus !== '200' || /^MYMEMORY WARNING/i.test(out)) {
    if (/QUOTA|ALL AVAILABLE FREE TRANSLATIONS/i.test(out + (data.responseDetails || '')) || data.responseStatus == 429) {
      throw new Error('Das tägliche Übersetzungs-Limit ist erreicht. Morgen geht es wieder – oder unter «Mehr» eine E-Mail für ein höheres Limit eintragen.');
    }
    throw new Error('Übersetzung fehlgeschlagen.');
  }
  return out.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

// Längere Texte in Stücke < 450 Zeichen teilen (Limit des Dienstes)
function chunks(text) {
  if (text.length <= 450) return [text];
  const parts = text.match(/[^.!?]+[.!?]*\s*/g) || [text];
  const out = []; let cur = '';
  for (const p of parts) {
    if ((cur + p).length > 450 && cur) { out.push(cur); cur = ''; }
    cur += p;
  }
  if (cur) out.push(cur);
  return out;
}

export async function translateRecipe(rec, from, { email, onProgress } = {}) {
  const cache = new Map();
  const tr = async (text) => {
    const t = text.trim();
    if (!t || !/\p{L}/u.test(t)) return text;
    if (!cache.has(t)) cache.set(t, Promise.all(chunks(t).map(c => mymemory(c, from, email))).then(a => a.join(' ').trim()));
    return cache.get(t);
  };
  // Einheiten zuerst umrechnen, sonst werden "cups" zu "Tassen" und nicht mehr erkannt
  const ingLines = String(rec.ingredients || '').split('\n').map(l => convertLine(l));
  const stepLines = String(rec.steps || '').split('\n').map(l => convertTemps(l));

  const jobs = [];
  const total = 2 + ingLines.length + stepLines.length;
  let done = 0;
  const run = async (fn) => { const r = await fn(); onProgress?.(++done, total); return r; };

  // Höchstens 4 Anfragen gleichzeitig
  const queue = [];
  const limit = (fn) => new Promise((res, rej) => { queue.push(() => run(fn).then(res, rej)); pump(); });
  let active = 0;
  function pump() {
    while (active < 4 && queue.length) {
      active++;
      queue.shift()().finally(() => { active--; pump(); });
    }
  }

  const title = limit(() => tr(rec.title || ''));
  const description = limit(() => tr(rec.description || ''));
  const ingredients = ingLines.map(l => limit(async () => {
    if (!l.trim() || /:\s*$/.test(l)) return l.trim() ? await tr(l) : l;
    const { prefix, rest } = splitQty(l);           // Menge + Einheit nicht übersetzen
    return rest ? prefix + (await tr(rest)) : l;
  }));
  const steps = stepLines.map(l => limit(() => tr(l)));
  jobs.push(title, description, ...ingredients, ...steps);

  const [t, d, ...rest] = await Promise.all(jobs);
  return {
    title: t,
    description: d,
    ingredients: rest.slice(0, ingLines.length).join('\n'),
    steps: rest.slice(ingLines.length).join('\n'),
  };
}
