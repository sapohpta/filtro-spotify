// core.js: lógica compartida por la página (index.html) y por la notificación (sw.js).
const VERSION = 5;

// ===================== CONFIGURACIÓN =====================
// Solo se cambia esta parte. Se pueden pegar los enlaces completos de Spotify.
const CONFIG = {
  CLIENT_ID:   '4ce329932af04641805da531a79ee449',
  FILTRO_1:    '2rCSZGRNOleBZdyWVR9EY6',
  FILTRO_2:    '5nj65loVC4yFJxKAUEEhXD',
  PRINCIPAL_1: '4xZcjPolTzNt5LaY2jcBgr',
  PRINCIPAL_2: '5qJ6h5uue2vhCitXHxDHvC',

  // Playlists de artistas: si una canción de ese artista pasa a las principales,
  // también se añade a su playlist. Una línea por artista, así:
  // { artista: 'enlace del artista', playlist: 'enlace de su playlist' },
  ARTISTAS: [
    { artista: '7oh6gwRCYhambO8qcKh3T1', playlist: '78NvVYFECjVtHOIDZg996d' }, // Creo
    { artista: '6GPIPA04mp4YwJJ27zXmln', playlist: '0ccWGHmeQ1tgY6pqLDPkzH' }, // Sui uzi
    { artista: '1l2oLiukA9i5jEtIyNWIEP', playlist: '6ir4rzdxtJ9QSIiiq7c35a' }, // Carpenter Brut
    { artista: '7gXb99Sf9nNmpNYeAgIQFG', playlist: '42GztZDRJEohjBT8n5wnKc' }, // Sub Urban
    { artista: '2HOMW1liAxI3URnEq95SMS', playlist: '1chm9iPhU8VfdajpAZKtvy' }, // MISSIO
    { artista: '2zJJIWKT0LiwdxcwW9RajQ', playlist: '4rxaCJ8ZYQiDq9JBRgqs7L' }, // Dax J
    { artista: '5d1n0kBkkvnk1r5CnaWOWe', playlist: '1ctq3qEX7rtGiWup0oACuF' }, // asoookha
    { artista: '0XS8JS8Q3wHpxMQQ49Tiyg', playlist: '3HoTdXL7nukEeOFry3D8De' }, // Marina and the Kats
    { artista: '7xUEVAixJOG51xLGQvRCLH', playlist: '3hXlyoZdxIYmlI1YxzUVmP' }, // AZALI
    { artista: '3eMRhrlKRHoJGeDEivWLjX', playlist: '0TCUxTY6SedvwBYkV3eD8m' }, // Lemkuuja
    { artista: '2XjqKvB2Xz9IdyjWPIHaXi', playlist: '0Dr7LFrKWA6cBnliF9siD2' }, // Sheena Ringo
    { artista: '6J7biCazzYhU3gM9j1wfid', playlist: '1O2A6fq4bDyEnikr4UnpHE' }, // Jamiroquai
  ],
  // true = solo cuenta el primer artista de la canción.
  // false = cuenta cualquier artista que aparezca en la canción (colaboraciones incluidas).
  SOLO_ARTISTA_PRINCIPAL: false
};
// =========================================================

const SCOPES = 'user-read-currently-playing user-read-playback-state user-modify-playback-state playlist-read-private playlist-modify-private playlist-modify-public';
const API = 'https://api.spotify.com/v1';
const BASE_URL = new URL('./', self.location.href).href;
const REDIRECT_URI = BASE_URL;
const NOTIF_TAG = 'filtro-spotify';

function toId(v, kind) {
  const s = String(v || '').trim();
  const m = s.match(new RegExp((kind || 'playlist') + '[/:]([A-Za-z0-9]{22})'));
  if (m) return m[1];
  return /^[A-Za-z0-9]{22}$/.test(s) ? s : null;
}
const P = { f1: toId(CONFIG.FILTRO_1), f2: toId(CONFIG.FILTRO_2), m1: toId(CONFIG.PRINCIPAL_1), m2: toId(CONFIG.PRINCIPAL_2) };
const GENERIC = { f1: 'Filtro 1', f2: 'Filtro 2', m1: 'Principal 1', m2: 'Principal 2' };
const configured = /^[A-Za-z0-9]{20,}$/.test(CONFIG.CLIENT_ID) && Object.values(P).every(Boolean);

const ARTIST_MAP = [];
const badArtistLines = [];
(CONFIG.ARTISTAS || []).forEach((a, i) => {
  const artist = toId(a && a.artista, 'artist');
  const playlist = toId(a && a.playlist);
  if (artist && playlist) ARTIST_MAP.push({ artist, playlist });
  else badArtistLines.push(i + 1);
});

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- Almacenamiento compartido (IndexedDB) ----------
let _db = null;
function openDb() {
  if (!_db) {
    _db = new Promise((res, rej) => {
      const r = indexedDB.open('filtro-spotify', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  return _db;
}
async function kvOp(mode, fn) {
  const d = await openDb();
  return new Promise((res, rej) => {
    const tx = d.transaction('kv', mode);
    const req = fn(tx.objectStore('kv'));
    tx.oncomplete = () => res(req ? req.result : undefined);
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error);
  });
}
const kv = {
  async get(k) { const v = await kvOp('readonly', s => s.get(k)); return v === undefined ? null : v; },
  set(k, v) { return kvOp('readwrite', s => s.put(v, k)); },
  del(k) { return kvOp('readwrite', s => s.delete(k)); }
};

// ---------- Inicio de sesión (PKCE, sin contraseña ni secreto en el código) ----------
class NeedLogin extends Error {}

function b64url(bytes) {
  let s = '';
  bytes.forEach(b => { s += String.fromCharCode(b); });
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function randomString(n) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(n)), x => chars[x % chars.length]).join('');
}
async function buildLoginUrl() {
  const verifier = randomString(64);
  const state = randomString(16);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  await kv.set('pkce', { verifier, state });
  const params = new URLSearchParams({
    response_type: 'code', client_id: CONFIG.CLIENT_ID, scope: SCOPES,
    redirect_uri: REDIRECT_URI, state,
    code_challenge_method: 'S256', code_challenge: b64url(new Uint8Array(digest))
  });
  return 'https://accounts.spotify.com/authorize?' + params;
}
async function tokenRequest(body) {
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body)
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(data.error_description || data.error || ('Error ' + r.status)); e.auth = true; throw e; }
  const prev = (await kv.get('tok')) || {};
  const tok = {
    access: data.access_token,
    refresh: data.refresh_token || prev.refresh,
    exp: Date.now() + (data.expires_in || 3600) * 1000,
    scope: data.scope || prev.scope || (body.grant_type === 'authorization_code' ? SCOPES : '')
  };
  await kv.set('tok', tok);
  return tok;
}
function hasAllScopes(tok) {
  const have = String((tok && tok.scope) || '').split(' ');
  return SCOPES.split(' ').every(s => have.includes(s));
}
async function exchangeCode(code, state) {
  const saved = await kv.get('pkce');
  await kv.del('pkce');
  if (!saved || saved.state !== state) throw new Error('La conexión no coincide. Toca "Conectar con Spotify" otra vez.');
  await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI, client_id: CONFIG.CLIENT_ID, code_verifier: saved.verifier });
}
async function accessToken(force) {
  const tok = await kv.get('tok');
  if (!tok) throw new NeedLogin();
  if (!force && tok.exp - 60000 > Date.now()) return tok.access;
  if (!tok.refresh) { await kv.del('tok'); throw new NeedLogin(); }
  try {
    return (await tokenRequest({ grant_type: 'refresh_token', refresh_token: tok.refresh, client_id: CONFIG.CLIENT_ID })).access;
  } catch (e) {
    if (e.auth) {
      // La página y la notificación pudieron renovar la sesión al mismo tiempo.
      const again = await kv.get('tok');
      if (again && again.access !== tok.access && again.exp - 60000 > Date.now()) return again.access;
      await kv.del('tok');
      throw new NeedLogin();
    }
    throw new Error('No hay conexión con Spotify. Revisa tu internet.');
  }
}

// ---------- Llamadas a Spotify ----------
async function api(path, opts, retried) {
  const { method = 'GET', body } = opts || {};
  const t = await accessToken(retried);
  const headers = { Authorization: 'Bearer ' + t };
  if (body) headers['Content-Type'] = 'application/json';
  let r;
  try {
    r = await fetch(path.startsWith('http') ? path : API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  } catch (e) {
    throw new Error('No hay conexión con Spotify. Revisa tu internet.');
  }
  if (r.status === 401 && !retried) return api(path, opts, true);
  if (r.status === 204) return null;
  const data = await r.json().catch(() => null);
  if (!r.ok) {
    const detail = data && data.error && data.error.message ? ' (' + data.error.message + ')' : '';
    let e;
    if (r.status === 429) e = new Error('Spotify pide esperar un momento antes de seguir. Intenta de nuevo en un rato.');
    else if (r.status === 404) e = new Error('Spotify no encontró lo que se pidió' + detail + '.');
    else if (r.status === 403) e = new Error('Spotify no permitió la acción' + detail + '.');
    else e = new Error('Error de Spotify ' + r.status + detail + '.');
    e.status = r.status;
    throw e;
  }
  return data;
}

const names = {};
const cache = {};

async function meta(id) {
  const d = await api('/playlists/' + id + '?fields=name,snapshot_id');
  names[id] = d.name;
  return d;
}
function nameOf(id) {
  if (names[id]) return names[id];
  for (const k of Object.keys(P)) if (P[k] === id) return GENERIC[k];
  return 'la playlist del artista';
}
function label(k) { return nameOf(P[k]); }

async function getUris(id) {
  const { snapshot_id } = await meta(id);
  if (cache[id] && cache[id].snap === snapshot_id) return cache[id].uris;
  const uris = [];
  let url = '/playlists/' + id + '/items?limit=100&additional_types=track,episode&fields=next,items(item(uri),track(uri))';
  while (url) {
    const d = await api(url);
    for (const it of (d && d.items) || []) {
      const o = it.item || it.track;
      uris.push(o && o.uri ? o.uri : null);
    }
    url = d && d.next ? d.next : null;
  }
  cache[id] = { snap: snapshot_id, uris };
  return uris;
}
async function addTo(id, uri, position) {
  const d = await api('/playlists/' + id + '/items', { method: 'POST', body: { uris: [uri], position } });
  if (cache[id]) { cache[id].uris.splice(position, 0, uri); cache[id].snap = d && d.snapshot_id; }
}
async function removeFrom(id, uri) {
  const d = await api('/playlists/' + id + '/items', { method: 'DELETE', body: { items: [{ uri }] } });
  if (cache[id]) { cache[id].uris = cache[id].uris.filter(u => u !== uri); cache[id].snap = d && d.snapshot_id; }
}

// ---------- Reproductor ----------
function pickImg(it) {
  const imgs = (it.album && it.album.images) || it.images || [];
  return (imgs[1] || imgs[0] || {}).url || '';
}
async function getCurrent() {
  const d = await api('/me/player?additional_types=track,episode');
  if (!d || !d.item) return null;
  const it = d.item;
  const ctxId = d.context && d.context.type === 'playlist' ? toId(d.context.uri) : null;
  return {
    uri: it.uri,
    name: it.name,
    artists: (it.artists || []).map(a => a.name).join(', ') || (it.show && it.show.name) || '',
    artistIds: (it.artists || []).map(a => a.id).filter(Boolean),
    img: pickImg(it),
    type: d.currently_playing_type || it.type,
    local: !!it.is_local || String(it.uri).startsWith('spotify:local:'),
    source: ctxId === P.f1 ? 'f1' : ctxId === P.f2 ? 'f2' : null,
    shuffle: !!d.shuffle_state,
    playing: !!d.is_playing
  };
}
async function shuffleNow() {
  try { const s = await api('/me/player'); return s ? !!s.shuffle_state : null; }
  catch (e) { return null; }
}
// Al cambiar la playlist que está sonando, Spotify puede apagar el modo aleatorio.
// Esto revisa un par de veces y lo deja como estaba. Devuelve un aviso si falla.
async function keepShuffle(was) {
  if (was !== true && was !== false) return null;
  try {
    for (const ms of [1200, 2500]) {
      await sleep(ms);
      const s = await api('/me/player');
      if (!s) return null;
      if (!!s.shuffle_state !== was) await api('/me/player/shuffle?state=' + was, { method: 'PUT' });
    }
  } catch (e) {
    if (e instanceof NeedLogin) return null;
    return 'No se pudo mantener el modo aleatorio. ' + (e.message || '');
  }
  return null;
}

// ---------- Decisiones ----------
function describe(a) {
  const n = '"' + a.name + '"';
  const extra = (a.added || []).filter(id => id !== P.m1 && id !== P.m2 && id !== P.f2).map(nameOf);
  const tail = extra.length ? ' y a ' + extra.join(' y ') : '';
  if (a.kind === 'direct') return 'Pasaste ' + n + ' directo a las principales' + tail;
  if (a.source === 'f1') return a.kind === 'keep' ? 'Pasaste ' + n + ' a ' + label('f2') : 'Sacaste ' + n + ' de ' + label('f1');
  if (a.kind !== 'keep') return 'Sacaste ' + n + ' de ' + label('f2');
  return 'Pasaste ' + n + ' a las principales' + tail;
}
function artistTargets(c) {
  const ids = CONFIG.SOLO_ARTISTA_PRINCIPAL ? c.artistIds.slice(0, 1) : c.artistIds;
  const out = [];
  for (const m of ARTIST_MAP) {
    if (ids.includes(m.artist) && !out.includes(m.playlist) && m.playlist !== P.m1 && m.playlist !== P.m2) out.push(m.playlist);
  }
  return out;
}
async function getLast() {
  const a = await kv.get('last');
  if (a && Array.isArray(a.added)) a.added = a.added.map(x => P[x] || x);
  return a;
}
function isDecided(c, last) {
  return !!(c && last && !last.undone && last.uri === c.uri);
}

// Mueve la canción según la decisión. Devuelve { last, notes }.
// kind: 'drop' (sacar), 'keep' (pasar al siguiente paso) o 'direct' (del Filtro 1 directo a las principales).
async function decide(c, kind) {
  if (kind === 'direct' && c.source !== 'f1') throw new Error('Pasar directo a las principales solo se puede desde el Filtro 1.');
  await ensureDay(); // anota cuántas canciones había al empezar el día, antes de mover nada
  const src = P[c.source];
  const notes = [];
  const srcUris = await getUris(src);
  const index = srcUris.indexOf(c.uri);
  if (index < 0) throw new Error('"' + c.name + '" ya no está en ' + label(c.source) + '. Toca Actualizar.');
  const added = [];
  const toMains = kind === 'direct' || (kind === 'keep' && c.source === 'f2');
  if (kind === 'keep' || kind === 'direct') {
    const targets = toMains ? [P.m1, P.m2] : [P.f2];
    for (const id of targets) {
      const uris = await getUris(id);
      if (uris.includes(c.uri)) notes.push('Ya estaba en ' + nameOf(id) + ', así que no se añadió otra vez.');
      else { await addTo(id, c.uri, 0); added.push(id); }
    }
    // Playlists de artistas: si una falla, se avisa pero la aprobación sigue.
    if (toMains) {
      for (const id of artistTargets(c)) {
        try {
          const uris = await getUris(id);
          if (uris.includes(c.uri)) notes.push('Ya estaba en ' + nameOf(id) + ', así que no se añadió otra vez.');
          else { await addTo(id, c.uri, 0); added.push(id); }
        } catch (e) {
          if (e instanceof NeedLogin) throw e;
          notes.push('No se pudo añadir a ' + nameOf(id) + '. ' + (e.message || ''));
        }
      }
    }
  }
  // Se quita de la playlist de origen solo después de añadirla a las de destino.
  await removeFrom(src, c.uri);
  const last = { kind, uri: c.uri, name: c.name, source: c.source, index, added, undone: false, day: todayStr() };
  await kv.set('last', last);
  await bumpDay(1);
  return { last, notes };
}

// Deshace la última decisión. Devuelve el mensaje, o null si no había nada que deshacer.
async function undoLast() {
  const a = await getLast();
  if (!a || a.undone) return null;
  for (const id of a.added) await removeFrom(id, a.uri);
  const uris = await getUris(P[a.source]);
  if (!uris.includes(a.uri)) await addTo(P[a.source], a.uri, Math.min(a.index, uris.length));
  a.undone = true;
  await kv.set('last', a);
  await bumpDay(-1, a.day);
  const from = a.added.length ? ' y salió de ' + a.added.map(nameOf).join(' y ') : '';
  return 'Deshecho: "' + a.name + '" volvió a ' + label(a.source) + from + '.';
}

// ---------- Contador del día ----------
// La meta de hoy se calcula con las canciones que había en los filtros al empezar el día
// (la primera vez que se usa la página o la notificación ese día) y con los días que faltan.
const METAS = {
  dic31: { label: '31 dic', date: '2026-12-31' },
  ene17: { label: '17 ene', date: '2027-01-17' }
};
function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function daysLeft(deadline) { // contando hoy
  const [y, m, d] = deadline.split('-').map(Number);
  const [ty, tm, td] = todayStr().split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ty, tm - 1, td)) / 864e5) + 1;
}
async function countOf(id) {
  const d = await api('/playlists/' + id + '/items?limit=1&fields=total');
  return d && typeof d.total === 'number' ? d.total : 0;
}
async function filterCounts() {
  const [f1, f2] = await Promise.all([countOf(P.f1), countOf(P.f2)]);
  return { f1, f2 };
}
async function ensureDay(counts) {
  const t = todayStr();
  let day = await kv.get('day');
  if (!day || day.date !== t) {
    const c = counts || await filterCounts();
    day = { date: t, startF1: c.f1, startF2: c.f2, done: 0 };
    await kv.set('day', day);
  }
  return day;
}
async function bumpDay(delta, actionDay) {
  const day = await ensureDay();
  if (actionDay && actionDay !== day.date) return day; // deshacer algo de otro día no cambia el contador de hoy
  day.done = Math.max(0, day.done + delta);
  await kv.set('day', day);
  return day;
}
async function getMeta() {
  const m = await kv.get('meta');
  return METAS[m] ? m : 'ene17';
}
// Meta segura: supone que todo lo que queda en el Filtro 1 podría pasar al Filtro 2
// (cada una de esas canciones necesitaría dos decisiones).
function dailyTarget(day, metaKey) {
  const left = daysLeft(METAS[metaKey].date);
  const pending = 2 * day.startF1 + day.startF2;
  return { left, target: left > 0 ? Math.ceil(pending / left) : null };
}

// ---------- Contenido de la notificación ----------
function buildNotification(c, last, lines, opts) {
  opts = opts || {};
  const max = (typeof Notification !== 'undefined' && Notification.maxActions) || 2;
  const refreshBtn = { action: 'refresh', title: 'Actualizar' };
  let title, body, icon;
  let actions = [];
  let data = { state: 'other' };

  if (opts.login) {
    title = 'Conéctate otra vez con Spotify';
    body = 'Toca para abrir la página.';
    data = { state: 'login' };
  } else if (opts.error) {
    title = 'No se pudo completar';
    body = opts.error;
    actions = [refreshBtn];
    if (c && c.img) icon = c.img;
  } else if (!c) {
    title = 'No hay nada sonando en Spotify';
    body = 'Pon a sonar el Filtro 1 o el Filtro 2 y toca Actualizar.';
    actions = [refreshBtn];
  } else {
    icon = c.img || undefined;
    if (opts.busy) {
      title = c.name;
      body = opts.busy;
      data = { state: 'busy' };
    } else if (c.type !== 'track' || c.local) {
      title = c.name;
      body = 'Esto solo funciona con canciones de Spotify.';
      actions = [refreshBtn];
    } else if (!c.source) {
      title = c.name;
      body = c.artists + ' · No suena desde un filtro';
      actions = [refreshBtn];
    } else if (isDecided(c, last)) {
      title = describe(last);
      body = 'Pasa a la siguiente en Spotify y toca Actualizar.';
      actions = [{ action: 'undo', title: 'Deshacer' }, refreshBtn];
      data = { state: 'decided', uri: c.uri };
    } else {
      const isF1 = c.source === 'f1';
      title = c.name;
      body = c.artists + ' · ' + GENERIC[c.source];
      actions = [
        { action: 'drop', title: isF1 ? 'No me gusta' : 'Descartar' },
        { action: 'keep', title: isF1 ? 'Me gusta' : 'Aprobar' }
      ];
      if (max >= 3) actions.push(refreshBtn);
      data = { state: 'decide', uri: c.uri, source: c.source };
    }
  }
  const all = (lines || []).filter(Boolean).concat([body]);
  return {
    title,
    options: {
      body: all.join('\n'), tag: NOTIF_TAG, renotify: false, silent: true, requireInteraction: true,
      icon, data, actions: actions.slice(0, max)
    }
  };
}
