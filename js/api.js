// Datenzugriff: Supabase (gemeinsam, online) oder Demo-Modus (nur dieses Gerät)
import { SUPABASE_URL, SUPABASE_KEY } from '../config.js';

const BUCKET = 'recipe-images';
const FIELDS = ['title', 'description', 'ingredients', 'steps', 'servings', 'total_minutes',
  'source_url', 'image_path', 'tags', 'favorite', 'added_by_name', 'related_ids'];

const isoDay = d => d.toISOString().slice(0, 10);
const planFrom = () => isoDay(new Date(Date.now() - 21 * 864e5));   // Plan ab 3 Wochen zurück laden

export const isConfigured = !SUPABASE_URL.includes('DEIN-PROJEKT') && !SUPABASE_KEY.startsWith('DEIN-');

function pick(rec) {
  const o = {};
  for (const f of FIELDS) if (f in rec) o[f] = rec[f];
  return o;
}

// ---------------- Supabase ----------------
async function supabaseApi() {
  const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2');
  const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });

  const must = ({ data, error }) => { if (error) throw error; return data; };
  let user = null;
  sb.auth.onAuthStateChange((_e, s) => { user = s?.user || null; });

  return {
    demo: false,
    me() { return { id: user?.id, name: user?.user_metadata?.name || (user?.email || '').split('@')[0] }; },
    async setMyName(name) {
      const d = must(await sb.auth.updateUser({ data: { name } }));
      user = d.user;
    },
    async getSession() { const s = (await sb.auth.getSession()).data.session; user = s?.user || null; return s; },
    onAuth(cb) { sb.auth.onAuthStateChange((_e, s) => cb(s)); },
    async signIn(email, password) { must(await sb.auth.signInWithPassword({ email, password })); },
    async signUp(email, password) {
      const d = must(await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.href.split('#')[0] } }));
      return !!d.session;
    },
    async signOut() { await sb.auth.signOut(); },

    async loadAll() {
      const [recipes, categories, plan, logs] = await Promise.all([
        sb.from('recipes').select('*, recipe_categories(category_id)').order('updated_at', { ascending: false }).then(must),
        sb.from('categories').select('*').order('name').then(must),
        sb.from('meal_plan').select('*').gte('day', planFrom()).order('day').order('created_at').then(must),
        sb.from('cook_log').select('*').order('cooked_on', { ascending: false }).order('created_at', { ascending: false }).then(must),
      ]);
      return {
        plan,
        logs,
        recipes: recipes.map(({ recipe_categories, ...r }) => ({ ...r, category_ids: (recipe_categories || []).map(x => x.category_id) })),
        categories,
      };
    },

    async saveRecipe(rec, { imageBlob, removeImage } = {}) {
      const oldPath = rec.image_path || null;
      const row = pick(rec);
      if (imageBlob) {
        const path = `${crypto.randomUUID()}.jpg`;
        must(await sb.storage.from(BUCKET).upload(path, imageBlob, { contentType: 'image/jpeg' }));
        row.image_path = path;
      } else if (removeImage) {
        row.image_path = null;
      }
      const saved = rec.id
        ? must(await sb.from('recipes').update(row).eq('id', rec.id).select().single())
        : must(await sb.from('recipes').insert(row).select().single());

      must(await sb.from('recipe_categories').delete().eq('recipe_id', saved.id));
      const ids = rec.category_ids || [];
      if (ids.length) {
        must(await sb.from('recipe_categories').insert(ids.map(category_id => ({ recipe_id: saved.id, category_id }))));
      }
      if (oldPath && oldPath !== saved.image_path) await sb.storage.from(BUCKET).remove([oldPath]);
      return { ...saved, category_ids: ids };
    },

    async setFavorite(id, favorite) {
      must(await sb.from('recipes').update({ favorite }).eq('id', id));
    },

    async deleteRecipe(rec) {
      must(await sb.from('recipes').delete().eq('id', rec.id));
      if (rec.image_path) await sb.storage.from(BUCKET).remove([rec.image_path]);
    },

    async addCategory(name) { return must(await sb.from('categories').insert({ name }).select().single()); },
    async setRelated(id, related_ids) { must(await sb.from('recipes').update({ related_ids }).eq('id', id)); },
    async addPlan(row) { return must(await sb.from('meal_plan').insert(row).select().single()); },
    async updatePlan(id, patch) { must(await sb.from('meal_plan').update(patch).eq('id', id)); },
    async removePlan(id) { must(await sb.from('meal_plan').delete().eq('id', id)); },
    async addLog(row) { return must(await sb.from('cook_log').insert(row).select().single()); },
    async removeLog(id) { must(await sb.from('cook_log').delete().eq('id', id)); },

    async renameCategory(id, name) { must(await sb.from('categories').update({ name }).eq('id', id)); },
    async deleteCategory(id) { must(await sb.from('categories').delete().eq('id', id)); },

    async imageUrls(paths) {
      if (!paths.length) return {};
      const data = must(await sb.storage.from(BUCKET).createSignedUrls(paths, 60 * 60 * 24));
      const out = {};
      for (const d of data) if (d.signedUrl) out[d.path] = d.signedUrl;
      return out;
    },

    async importUrl(url) {
      const { data, error } = await sb.functions.invoke('import-recipe', { body: { url } });
      if (error) {
        let msg = 'Import fehlgeschlagen.';
        try { msg = (await error.context.json()).error || msg; } catch { /* ignore */ }
        throw new Error(msg);
      }
      return data;
    },

    async fetchImage(imageUrl) {
      const { data, error } = await sb.functions.invoke('import-recipe', { body: { imageUrl } });
      if (error) {
        let msg = 'Bild konnte nicht geladen werden.';
        try { msg = (await error.context.json()).error || msg; } catch { /* ignore */ }
        throw new Error(msg);
      }
      return data.imageData;
    },

    async addToBring(items) {
      const { data, error } = await sb.functions.invoke('bring', { body: { items } });
      if (error) {
        let msg = 'Übertragung zu Bring! fehlgeschlagen.';
        try { msg = (await error.context.json()).error || msg; } catch { /* ignore */ }
        throw new Error(msg);
      }
      return data;
    },
  };
}

// ---------------- Demo (localStorage) ----------------
function demoApi() {
  const KEY = 'rezepte-demo';
  const load = () => {
    try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; }
  };
  let db = load() || {
    recipes: [],
    categories: ['Hauptgang', 'Dessert', 'Backen', 'Vegetarisch', 'Schnell']
      .map(name => ({ id: crypto.randomUUID(), name })),
    images: {},
  };
  db.plan ||= [];
  db.logs ||= [];
  db.me ||= { id: 'demo-user', name: '' };
  const persist = () => {
    try { localStorage.setItem(KEY, JSON.stringify(db)); }
    catch { throw new Error('Gerätespeicher voll – im Demo-Modus sind nur wenige Fotos möglich.'); }
  };
  const blobToDataUrl = b => new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); });

  return {
    demo: true,
    me() { return { id: db.me.id, name: db.me.name || 'Ich' }; },
    async setMyName(name) { db.me.name = name; persist(); },
    async getSession() { return { user: { email: 'Demo-Modus' } }; },
    onAuth() {},
    async signIn() {}, async signUp() { return true; }, async signOut() {},
    async loadAll() {
      return {
        recipes: structuredClone(db.recipes),
        categories: [...db.categories].sort((a, b) => a.name.localeCompare(b.name, 'de')),
        plan: structuredClone(db.plan).sort((a, b) => a.day.localeCompare(b.day)),
        logs: structuredClone(db.logs).sort((a, b) => b.cooked_on.localeCompare(a.cooked_on) || b.created_at.localeCompare(a.created_at)),
      };
    },
    async saveRecipe(rec, { imageBlob, removeImage } = {}) {
      const now = new Date().toISOString();
      const row = { ...pick(rec), category_ids: rec.category_ids || [], updated_at: now };
      if (imageBlob) {
        const path = crypto.randomUUID();
        db.images[path] = await blobToDataUrl(imageBlob);
        if (rec.image_path) delete db.images[rec.image_path];
        row.image_path = path;
      } else if (removeImage) {
        if (rec.image_path) delete db.images[rec.image_path];
        row.image_path = null;
      }
      let saved;
      if (rec.id) {
        const i = db.recipes.findIndex(r => r.id === rec.id);
        saved = db.recipes[i] = { ...db.recipes[i], ...row };
      } else {
        saved = { id: crypto.randomUUID(), created_at: now, created_by: db.me.id, favorite: false, tags: [], related_ids: [], ...row };
        db.recipes.unshift(saved);
      }
      db.recipes.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      persist();
      return structuredClone(saved);
    },
    async setFavorite(id, favorite) {
      const r = db.recipes.find(r => r.id === id); if (r) r.favorite = favorite; persist();
    },
    async deleteRecipe(rec) {
      db.recipes = db.recipes.filter(r => r.id !== rec.id);
      db.plan = db.plan.filter(p => p.recipe_id !== rec.id);
      db.logs = db.logs.filter(l => l.recipe_id !== rec.id);
      if (rec.image_path) delete db.images[rec.image_path];
      persist();
    },
    async addCategory(name) {
      if (db.categories.some(c => c.name.toLowerCase() === name.toLowerCase())) throw new Error('Diese Kategorie gibt es schon.');
      const c = { id: crypto.randomUUID(), name }; db.categories.push(c); persist(); return c;
    },
    async renameCategory(id, name) { db.categories.find(c => c.id === id).name = name; persist(); },
    async setRelated(id, related_ids) { const r = db.recipes.find(x => x.id === id); if (r) r.related_ids = related_ids; persist(); },
    async addPlan(row) { const p = { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...row }; db.plan.push(p); persist(); return structuredClone(p); },
    async updatePlan(id, patch) { Object.assign(db.plan.find(p => p.id === id) || {}, patch); persist(); },
    async removePlan(id) { db.plan = db.plan.filter(p => p.id !== id); persist(); },
    async addLog(row) { const l = { id: crypto.randomUUID(), created_at: new Date().toISOString(), created_by: db.me.id, ...row }; db.logs.push(l); persist(); return structuredClone(l); },
    async removeLog(id) { db.logs = db.logs.filter(l => l.id !== id); persist(); },

    async deleteCategory(id) {
      db.categories = db.categories.filter(c => c.id !== id);
      db.recipes.forEach(r => { r.category_ids = (r.category_ids || []).filter(x => x !== id); });
      persist();
    },
    async imageUrls(paths) {
      const out = {}; for (const p of paths) if (db.images[p]) out[p] = db.images[p]; return out;
    },
    async fetchImage(url) {
      try {
        const res = await fetch(url);
        const b = await res.blob();
        if (!b.type.startsWith('image/')) throw new Error();
        return await blobToDataUrl(b);
      } catch { throw new Error('Im Demo-Modus geht nur «Bild einfügen» – Links funktionieren erst mit Supabase.'); }
    },
    async addToBring() {
      throw new Error('Bring! funktioniert erst, wenn Supabase und die Bring!-Funktion eingerichtet sind.');
    },
    async importUrl() {
      throw new Error('Link-Import geht erst, wenn Supabase eingerichtet ist. Kopiere bis dahin den Beschreibungstext und füge ihn ein.');
    },
  };
}

export async function createApi() {
  return isConfigured ? supabaseApi() : demoApi();
}
