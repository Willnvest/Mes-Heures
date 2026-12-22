// MES HEURES — fonction serveur « restauration » (Supabase Edge Function).
// Republie la dernière version stable du CODE de l'application (jamais la base de données).
// Accès : administrateur listé dans public.admins ET connecté avec la double authentification (aal2),
// vérifié par le serveur à chaque appel. Secret requis côté Supabase : GITHUB_TOKEN (jeton GitHub à portée
// limitée : Contents en écriture sur les dépôts concernés). Aucun secret n'est écrit dans ce fichier.

// Version stable officielle. Le SHA d'un commit Git est une empreinte cryptographique de tout son contenu :
// si l'arbre du commit ne correspond pas à STABLE.tree, la sauvegarde est déclarée non intègre et rien n'est fait.
const STABLE = {
  version: '2026.12.15-v24',
  cache: 'mes-heures-v24',
  commit: '9affc950c27daa75a26e8960675e27e58c724cdb',
  tree: 'b2ce012c496bca7b25afda1bb8c3fd5049eaebee',
  date: '2026-12-15',
};
// Dossiers repris de la version EN LIGNE lors d'une restauration : le centre d'administration (pour garder ce
// bouton et l'état de la restauration) et les scripts serveur (documentation, non exécutés par le site).
// CNAME : nom de domaine du site (mesheures.willnvest.fr depuis le 21/12/2026). Absent de la v24 : sans lui, une
// restauration déconnecterait le domaine et changerait l'adresse (et donc les données locales) de tous les téléphones.
// vendor : bibliothèques servies par l'application depuis la v26 (2eb8e58) ; le centre d'administration charge
// ../vendor/supabase.js. Sans ce dossier, le centre (et ce bouton) ne fonctionnerait plus après une restauration.
const KEEP = ['admin', 'serveur', 'CNAME', 'vendor'];
const TARGETS: Record<string, { repo: string; site: string; branch: string }> = {
  production: { repo: 'Willnvest/mes-heures', site: 'https://mesheures.willnvest.fr/', branch: 'main' },
  preproduction: { repo: 'Willnvest/mes-heures-preprod', site: 'https://willnvest.github.io/mes-heures-preprod/', branch: 'main' },
};
const GH = Deno.env.get('GITHUB_API') || 'https://api.github.com';
// Origines autorisées à appeler la fonction depuis un navigateur (le contrôle d'accès réel reste le jeton + aal2).
const ORIGINES = (Deno.env.get('CORS_ORIGIN') || 'https://mesheures.willnvest.fr,https://willnvest.github.io').split(',').map((x) => x.trim());
let CORS: Record<string, string> = {};
function corsPour(req: Request) {
  const o = req.headers.get('Origin') || '';
  const ok = ORIGINES.includes('*') ? '*' : ORIGINES.includes(o) ? o : ORIGINES[0];
  return { 'Access-Control-Allow-Origin': ok, Vary: 'Origin', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' } });

class Refus extends Error { code: string; constructor(code: string, msg: string) { super(msg); this.code = code; } }

async function gh(path: string, init: RequestInit = {}) {
  const token = Deno.env.get('GITHUB_TOKEN');
  if (!token) throw new Refus('JETON_ABSENT', 'Le secret GITHUB_TOKEN n\'est pas configuré dans Supabase.');
  const res = await fetch(GH + path, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'mes-heures-restauration', ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
  });
  const txt = await res.text();
  let data: any = null; try { data = txt ? JSON.parse(txt) : null; } catch { data = null; }
  if (!res.ok) throw new Refus('GITHUB_' + res.status, `GitHub a répondu ${res.status} sur ${path.replace(/\/repos\/[^/]+\/[^/]+/, '')}`);
  return data;
}

// Contrôle d'accès côté serveur, avec le jeton de la personne qui appelle (jamais la clé service_role).
async function checkAdmin(req: Request, exigeMfa: boolean) {
  const auth = req.headers.get('Authorization') || '';
  const jwt = auth.replace(/^Bearer\s+/i, '');
  if (!jwt) throw new Refus('ACCES_REFUSE', 'Connexion requise.');
  let claims: any = {};
  try { claims = JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch { throw new Refus('ACCES_REFUSE', 'Jeton illisible.'); }
  // La signature du jeton est vérifiée par Supabase (verify_jwt) avant d'arriver ici, puis par PostgREST ci-dessous.
  const who = await rest(jwt, 'admin_whoami', { p_login: false });
  if (!who?.admin) throw new Refus('ACCES_REFUSE', 'Réservé aux administrateurs.');
  // Consulter l'état : administrateur. Restaurer : administrateur AVEC double authentification validée (aal2).
  if (exigeMfa && (claims.aal !== 'aal2' || !who?.mfa)) throw new Refus('MFA_REQUISE', 'La double authentification est obligatoire pour restaurer une version.');
  return { jwt, id: String(claims.sub || ''), email: String(claims.email || '') };
}
async function rest(jwt: string, fn: string, args: unknown) {
  const url = Deno.env.get('SUPABASE_URL'); const key = clePublique();
  const res = await fetch(`${url}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: key, Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
  const txt = await res.text();
  if (!res.ok) throw new Refus(/ACCES_REFUSE/.test(txt) ? 'ACCES_REFUSE' : 'SERVEUR', `Contrôle serveur refusé (${res.status}).`);
  return txt ? JSON.parse(txt) : null;
}
// Journal : ligne écrite par le serveur dans public.admin_log (clé service_role fournie par Supabase à la fonction,
// jamais transmise au téléphone). Un échec du journal est signalé dans la réponse, jamais passé sous silence.
// Clés fournies par Supabase à la fonction : nouvelles clés (objets JSON nommés) d'abord, anciennes clés en repli
// (elles cessent de fonctionner fin 2026). La clé secrète ne quitte jamais le serveur et n'est envoyée que dans
// l'en-tête « apikey », comme l'exige Supabase pour les clés sb_secret_.
function cle(nouvelle: string, ancienne: string): string {
  try { const o = JSON.parse(Deno.env.get(nouvelle) || ''); if (o && typeof o === 'object') return o.default || Object.values(o)[0] as string || ''; } catch { /* absente */ }
  return Deno.env.get(ancienne) || '';
}
const clePublique = () => cle('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY');
const cleSecrete = () => cle('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY');

async function journal(who: { id: string; email: string }, action: string, details: Record<string, unknown>) {
  const url = Deno.env.get('SUPABASE_URL'); const key = cleSecrete();
  if (!key) return false;
  try {
    // Clé sb_secret_ : en-tête apikey seul. Ancienne clé service_role (jeton JWT) : acceptée aussi en Authorization.
    const h: Record<string, string> = { apikey: key, 'Content-Type': 'application/json', Prefer: 'return=minimal' };
    if (!key.startsWith('sb_')) h.Authorization = `Bearer ${key}`;
    const res = await fetch(`${url}/rest/v1/admin_log`, { method: 'POST', headers: h,
      body: JSON.stringify({ admin_id: who.id, admin_email: who.email, action, details }) });
    return res.ok;
  } catch { return false; }
}

// Version réellement servie par GitHub Pages (ce que reçoivent les téléphones).
async function servie(site: string) {
  const bust = `v=${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
  const out: { cache: string | null; version: string | null } = { cache: null, version: null };
  try { const sw = await (await fetch(`${site}sw.js?${bust}`, { cache: 'no-store' })).text(); out.cache = sw.match(/const CACHE = '([^']+)'/)?.[1] || null; } catch { /* site injoignable */ }
  try { const html = await (await fetch(`${site}index.html?${bust}`, { cache: 'no-store' })).text(); out.version = html.match(/APP_VERSION = '([^']+)'/)?.[1] || null; } catch { /* idem */ }
  return out;
}

async function etat(t: { repo: string; site: string; branch: string }) {
  const r = { publiee: null as any, stable: { ...STABLE }, integrite: 'inconnue', mecanisme: 'indisponible', detail: '' };
  try {
    const ref = await gh(`/repos/${t.repo}/git/ref/heads/${t.branch}`);
    const head = await gh(`/repos/${t.repo}/git/commits/${ref.object.sha}`);
    r.publiee = { commit: ref.object.sha, date: head.committer?.date, message: String(head.message || '').split('\n')[0].slice(0, 140), ...(await servie(t.site)) };
    const st = await gh(`/repos/${t.repo}/git/commits/${STABLE.commit}`).catch((e) => { if ((e as Refus).code === 'GITHUB_404' || (e as Refus).code === 'GITHUB_422') return null; throw e; });
    r.integrite = !st ? 'introuvable' : st.tree?.sha === STABLE.tree ? 'ok' : 'alteree';
    const repo = await gh(`/repos/${t.repo}`);
    r.mecanisme = repo?.permissions?.push ? (r.integrite === 'ok' ? 'disponible' : 'bloque') : 'droits_insuffisants';
    r.publiee.estStable = r.publiee.cache === STABLE.cache && r.publiee.version === STABLE.version;
  } catch (e) { r.detail = (e as Error).message; if ((e as Refus).code === 'JETON_ABSENT') r.mecanisme = 'jeton_absent'; }
  return r;
}

async function restaurer(t: { repo: string; site: string; branch: string }, who: { jwt: string; id: string; email: string }, cible: string) {
  // 1. Intégrité de la sauvegarde.
  const st = await gh(`/repos/${t.repo}/git/commits/${STABLE.commit}`).catch((e) => { if ((e as Refus).code === 'GITHUB_404' || (e as Refus).code === 'GITHUB_422') return null; throw e; });
  if (!st) throw new Refus('SAUVEGARDE_INTROUVABLE', 'Le commit de la version stable est introuvable dans le dépôt.');
  if (st.tree?.sha !== STABLE.tree) throw new Refus('SAUVEGARDE_ALTEREE', 'L\'empreinte de la version stable ne correspond pas : restauration annulée.');
  // 2. État actuel.
  const ref = await gh(`/repos/${t.repo}/git/ref/heads/${t.branch}`);
  const cur = await gh(`/repos/${t.repo}/git/commits/${ref.object.sha}`);
  const curTree = await gh(`/repos/${t.repo}/git/trees/${cur.tree.sha}`);
  const stTree = await gh(`/repos/${t.repo}/git/trees/${STABLE.tree}`);
  if (curTree.truncated || stTree.truncated) throw new Refus('ARBRE_TRONQUE', 'Arborescence trop grande pour être traitée.');
  // 3. Nouvel arbre = code stable + dossiers conservés de la version en ligne.
  const entries = stTree.tree.filter((e: any) => !KEEP.includes(e.path)).map((e: any) => ({ path: e.path, mode: e.mode, type: e.type, sha: e.sha }));
  for (const k of KEEP) { const e = curTree.tree.find((x: any) => x.path === k) || stTree.tree.find((x: any) => x.path === k); if (e) entries.push({ path: e.path, mode: e.mode, type: e.type, sha: e.sha }); }
  const tree = await gh(`/repos/${t.repo}/git/trees`, { method: 'POST', body: JSON.stringify({ tree: entries }) });
  if (tree.sha === cur.tree.sha) {
    const j = await journal(who, 'restauration_version', { cible, resultat: 'deja_en_place', stable: STABLE.version, commit: ref.object.sha.slice(0, 12) });
    return { resultat: 'deja_en_place', commit: ref.object.sha, journal: j };
  }
  // 4. Republication : nouveau commit au-dessus de l'historique (rien n'est effacé), avance simple de la branche.
  const commit = await gh(`/repos/${t.repo}/git/commits`, { method: 'POST', body: JSON.stringify({
    message: `Restauration de la version stable ${STABLE.version} (commit ${STABLE.commit.slice(0, 7)}) depuis le centre d'administration`,
    tree: tree.sha, parents: [ref.object.sha] }) });
  await gh(`/repos/${t.repo}/git/refs/heads/${t.branch}`, { method: 'PATCH', body: JSON.stringify({ sha: commit.sha, force: false }) });
  const j = await journal(who, 'restauration_version', { cible, resultat: 'publiee', stable: STABLE.version, de: ref.object.sha.slice(0, 12), vers: commit.sha.slice(0, 12) });
  return { resultat: 'publiee', commit: commit.sha, precedent: ref.object.sha, journal: j };
}

Deno.serve(async (req: Request) => {
  CORS = corsPour(req);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json(405, { erreur: 'METHODE' });
  try {
    const body = await req.json().catch(() => ({}));
    const cible = body.cible === 'preproduction' ? 'preproduction' : 'production';
    const t = TARGETS[cible];
    const who = await checkAdmin(req, body.action === 'restaurer');
    if (body.action === 'etat') return json(200, { cible, ...(await etat(t)) });
    if (body.action === 'restaurer') {
      if (body.confirmation !== 'RESTAURER') throw new Refus('CONFIRMATION', 'Confirmation explicite manquante.');
      const res = await restaurer(t, who, cible);
      return json(200, { cible, ...res, stable: STABLE });
    }
    return json(400, { erreur: 'ACTION' });
  } catch (e) {
    const code = (e as Refus).code || 'ERREUR';
    const status = ['ACCES_REFUSE', 'MFA_REQUISE'].includes(code) ? 403 : code === 'CONFIRMATION' ? 400 : 502;
    return json(status, { erreur: code, message: (e as Error).message });
  }
});
