{
/* ====================== Compte et synchronisation (Supabase) ====================== */
// Les données sont gardées sur le téléphone ET dans le compte de l'utilisateur :
// après une réinstallation ou un changement de téléphone, il se reconnecte et retrouve tout.
// La table « user_data » est protégée : chacun ne peut lire et modifier que sa propre ligne.
const SB_URL = 'https://mrkplkaornwpowbfyhhy.supabase.co';
const SB_KEY = 'sb_publishable_puRUUzZDzQfINhntLzO5yg_eDUlKa5P';
const LS = 'mes-heures:v2';
// Adresse d'arrivée lue AVANT que supabase-js n'efface le jeton du lien (lien de récupération ou lien expiré).
const BOOT_HASH = location.hash, BOOT_SEARCH = location.search;
const sb = window.supabase?.createClient ? window.supabase.createClient(SB_URL, SB_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } }) : null;
// Abonnement immédiat : l'événement PASSWORD_RECOVERY peut arriver avant la fin du démarrage de l'application.
if (sb) sb.auth.onAuthStateChange((event, session) => {
  if (event === 'PASSWORD_RECOVERY') { S.recovery = true; store.user = session?.user || store.user; if (S.started) { S.view = 'newpass'; render(); checkNpMfa(); } }
});
const store = {
  data: null, user: null, timer: null, pushing: false, again: false, status: 'ok',
  readLocal() { try { const r = localStorage.getItem(LS); return r ? JSON.parse(r) : null; } catch (e) { return null; } },
  writeLocal() { try { if (this.data) localStorage.setItem(LS, JSON.stringify(this.data)); else localStorage.removeItem(LS); } catch (e) {} },
  async init() {
    this.data = this.readLocal();
    if (!sb) { this.status = 'offline'; return; }
    let err = null;
    try { const res = await sb.auth.getSession(); this.user = res.data?.session?.user || null; err = res.error || null; } catch (e) { this.user = null; err = e; }
    if (!this.user && err && this.data?.owner) {
      // Serveur injoignable ou en pause : la session ne peut pas être renouvelée. On garde l'accès aux données
      // de CE téléphone (elles appartiennent déjà à ce compte) ; l'envoi reprendra quand le serveur répondra.
      const saved = this.savedUser();
      if (saved && saved.id === this.data.owner) { this.user = saved; this.status = 'offline'; this.err = serverError(err, err?.status); return; }
    }
    if (this.user) await this.pull();
  },
  savedUser() {
    try { for (const k of Object.keys(localStorage)) if (/^sb-.*-auth-token$/.test(k)) { const v = JSON.parse(localStorage.getItem(k)); if (v?.user?.id) return v.user; } } catch (e) {}
    return null;
  },
  /** Versions mises de côté sur ce téléphone : copie gardée AVANT tout remplacement (conflit entre appareils,
      version du compte remplacée, restauration d'une version). Les 10 dernières, sur ce téléphone seulement. */
  versionsKey() { return LS + ':versions:' + (this.user?.id || 'local'); },
  versions() { try { return JSON.parse(localStorage.getItem(this.versionsKey())) || []; } catch (e) { return []; } },
  keepVersion(state, reason) {
    if (!state) return;
    const { dirty, owner, baseAt, baseSig, ...clean } = state;
    let list = this.versions();
    if (list.some((v) => sameContent(v.state, clean))) return; // déjà gardée
    list.unshift({ at: Date.now(), reason, state: clean }); list = list.slice(0, 10);
    for (;;) { try { localStorage.setItem(this.versionsKey(), JSON.stringify(list)); return; } catch (e) { if (list.length <= 1) return; list = list.slice(0, -1); } }
  },
  /** Récupère les données du compte. Plus de « la plus récente gagne » à l'aveugle : chaque copie retient la version
      du compte sur laquelle elle s'appuie (baseAt). Modifiée à la fois ici et ailleurs = conflit : la version du compte
      est affichée et celle de ce téléphone est mise de côté (Profil → Versions gardées), jamais effacée sans copie. */
  async pull() {
    if (!on('synchronisation') || inMaintenance()) { this.status = 'paused'; this.err = inMaintenance() ? 'maintenance en cours' : 'synchronisation suspendue'; return; }
    const pend = this.takePending();
    if (pend && (!this.data || (pend.updatedAt || 0) > (this.data.updatedAt || 0))) { this.data = { ...pend, owner: this.user.id, dirty: true }; this.writeLocal(); }
    if (pend) this.dropPending();
    const local = this.data;
    const mine = local && (!local.owner || local.owner === this.user.id);
    let row = null;
    try {
      const res = await sb.from('user_data').select('state, updated_at').eq('user_id', this.user.id).maybeSingle();
      if (res.error) { res.error.status = res.error.status || res.status; throw res.error; }
      row = res.data;
    } catch (e) {
      this.status = 'offline'; this.err = serverError(e, e?.status);
      if (!mine) this.data = null; // données d'un autre compte : on ne les montre pas
      return;
    }
    this.status = 'ok'; this.lastOk = Date.now();
    if (row && row.state) {
      const remoteTime = Date.parse(row.updated_at) || 0;
      if (mine && local.dirty) {
        // Le compte n'a pas changé depuis la dernière synchronisation : on envoie simplement les saisies de ce téléphone.
        if (local.baseAt && local.baseAt === row.updated_at) { this.data = local; this.data.owner = this.user.id; await this.push(); return; }
        // Le compte a été réécrit ailleurs mais SANS changement de contenu (ex. mise à jour des règles à l'ouverture) : pas un conflit.
        if (local.baseAt && local.baseSig && local.baseSig === contentSig(row.state)) { this.data = local; this.data.owner = this.user.id; this.data.baseAt = row.updated_at; await this.push(); return; }
        if (!sameContent(local, row.state)) {
          if (local.baseAt === undefined && (local.updatedAt || 0) > remoteTime) {
            // Copie d'une version précédente de l'application (sans repère) : règle d'avant conservée, mais la version du compte est d'abord mise de côté.
            this.keepVersion(row.state, 'compte'); this.data = local; this.data.owner = this.user.id; this.data.baseAt = row.updated_at; await this.push(); return;
          }
          // Conflit : modifié ici ET sur un autre appareil. Aucune des deux versions n'est perdue.
          this.keepVersion(local, 'conflit'); this.conflict = Date.now();
        }
      }
      this.data = { ...row.state, owner: this.user.id, dirty: false, baseAt: row.updated_at, baseSig: contentSig(row.state) };
      this.writeLocal();
    } else if (mine && local) {
      this.data = local; this.data.owner = this.user.id; this.data.updatedAt = this.data.updatedAt || Date.now(); this.data.baseAt = null; // null = « le compte n'avait pas encore de données »
      await this.push(); // première connexion : on envoie les données déjà saisies sur ce téléphone
    } else {
      this.data = null; this.writeLocal();
    }
  },
  save() {
    if (!this.data) return;
    this.data.updatedAt = Date.now(); this.data.dirty = true;
    if (this.user) this.data.owner = this.user.id;
    this.writeLocal();
    clearTimeout(this.timer); this.timer = setTimeout(() => this.push(), 800);
  },
  /** Envoi conditionnel : la ligne du compte n'est modifiée que si elle est encore la version sur laquelle s'appuie
      ce téléphone (filtre sur updated_at). Sinon, rien n'est écrasé : on relit le compte et le conflit est traité par pull(). */
  async push(retry = true) {
    if (!sb || !this.user || !this.data) return;
    if (!on('synchronisation') || inMaintenance()) { this.status = 'paused'; this.err = inMaintenance() ? 'maintenance en cours' : 'synchronisation suspendue'; syncBadge(); return; }
    if (this.pushing) { this.again = true; return; }
    this.pushing = true;
    const { dirty, baseAt, baseSig, ...state } = this.data;
    let conflict = false;
    try {
      const at = new Date(this.data.updatedAt || Date.now()).toISOString();
      const t = sb.from('user_data');
      const { data, error, status } = baseAt
        ? await t.update({ state, updated_at: at }).eq('user_id', this.user.id).eq('updated_at', baseAt).select('updated_at')
        : await t.insert({ user_id: this.user.id, state, updated_at: at }).select('updated_at');
      if (error && (error.code === '23505' || status === 409)) conflict = true; // la ligne existe déjà : créée par un autre appareil
      else if (error) { error.status = error.status || status; throw error; }
      else if (!data || !data.length) conflict = true; // la version du compte a changé depuis la dernière synchronisation
      else {
        if (this.data) { this.data.baseAt = data[0].updated_at; this.data.baseSig = contentSig(state); if ((this.data.updatedAt || 0) <= (state.updatedAt || 0)) this.data.dirty = false; this.writeLocal(); }
        this.status = 'ok'; this.err = ''; this.lastOk = Date.now();
        // Utilisation réelle = des journées d'heures ont été ajoutées, modifiées ou supprimées (au plus une mesure toutes les 10 minutes).
        const sig = JSON.stringify(this.data.shifts || []);
        if (sig !== (this.shiftSig ?? '[]') && Date.now() - (this.lastEditTrack || 0) > 600000) { this.shiftSig = sig; this.lastEditTrack = Date.now(); track('edit'); }
      }
    } catch (e) { this.status = 'offline'; this.err = serverError(e, e?.status); }
    this.pushing = false;
    if (conflict && retry) { this.again = false; await this.pull(); if (this.conflict) conflictNotice(); else if (this.data?.dirty) await this.push(false); syncBadge(); return; }
    if (this.again) { this.again = false; await this.push(); }
    syncBadge();
  },
  async flush() { clearTimeout(this.timer); if (this.data?.dirty) await this.push(); },
  forget(keep = true) {
    clearTimeout(this.timer);
    try {
      // Données pas encore envoyées : gardées sur le téléphone et renvoyées à la prochaine connexion de ce compte.
      if (keep && this.data && this.data.dirty && this.user) localStorage.setItem(LS + ':attente:' + this.user.id, JSON.stringify(this.data));
      localStorage.removeItem(LS);
      if (!keep && this.user) localStorage.removeItem(this.versionsKey()); // suppression du compte : les versions gardées partent aussi
    } catch (e) {}
    this.data = null; this.user = null;
  },
  takePending() {
    const k = LS + ':attente:' + this.user.id;
    try { const r = localStorage.getItem(k); return r ? JSON.parse(r) : null; } catch (e) { return null; }
  },
  dropPending() { try { localStorage.removeItem(LS + ':attente:' + this.user.id); } catch (e) {} },
};
/** Comparaison du contenu de deux copies, sans tenir compte de l'ordre des clés (jsonb le change) ni des repères de synchronisation. */
function stableJson(o) { return Array.isArray(o) ? '[' + o.map(stableJson).join(',') + ']' : o && typeof o === 'object' ? '{' + Object.keys(o).sort().map((k) => JSON.stringify(k) + ':' + stableJson(o[k])).join(',') + '}' : JSON.stringify(o ?? null); }
function contentJson(x) { const { dirty, owner, baseAt, baseSig, updatedAt, ...r } = x || {}; return stableJson(r); }
function sameContent(a, b) { return contentJson(a) === contentJson(b); }
/** Empreinte courte du contenu (cyrb53) : permet de savoir si la version du compte a réellement changé de contenu. */
function contentSig(x) { const t = contentJson(x); let h1 = 0xdeadbeef, h2 = 0x41c6ce57; for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909); h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36); }
function conflictNotice() { toast('Vos données ont aussi été modifiées sur un autre appareil. La version du compte est affichée ; celle de ce téléphone est gardée (Profil → Versions gardées).', true); if (typeof render === 'function') render(); }
const VERSION_WHY = { conflit: 'Version de ce téléphone, mise de côté : vos données avaient aussi été modifiées sur un autre appareil', compte: 'Version du compte, remplacée par celle de ce téléphone', 'avant-restauration': 'Version d\'avant une restauration' };
/** Versions gardées sur ce téléphone (sauvegardes automatiques avant tout remplacement). Montants masqués : on montre les journées. */
function versionsCard() {
  const list = store.user ? store.versions() : []; if (!list.length) return '';
  return `<section class="card" id="versions"><h3>Versions gardées sur ce téléphone</h3>
    ${store.conflict ? '<p class="warnt">Vos données ont été modifiées sur ce téléphone et sur un autre appareil. La version du compte est affichée ; celle de ce téléphone est gardée ci-dessous.</p>' : ''}
    <p class="small">Copie faite automatiquement avant chaque remplacement de vos données. Rien n'est effacé sans copie. Les 10 dernières sont gardées, sur ce téléphone seulement.</p>
    ${list.map((v, i) => `<div class="row"><span>${esc(new Date(v.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }))}<br><span class="small">${esc(VERSION_WHY[v.reason] || 'Version gardée')} · ${(v.state?.shifts || []).length} journée(s)</span></span><button class="btn soft" data-a="verrestore" data-i="${i}">Remettre</button></div>`).join('')}</section>`;
}
function serverLine() {
  if (!store.user) return '';
  if (store.status === 'ok') return `Serveur : en ligne ✓${store.lastOk ? ` · dernier échange à ${new Date(store.lastOk).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}` : ''}`;
  if (!navigator.onLine) return 'Serveur : pas de réseau sur ce téléphone';
  if (/pause/i.test(store.err || '')) return 'Serveur : EN PAUSE. Prévenez le responsable de l\'application (procédure : Supabase → Resume project).';
  return store.err ? 'Serveur : ne répond pas pour le moment' : 'Serveur : vérification…';
}
function syncBadge() {
  const sv = document.getElementById('srvstate'); if (sv) sv.textContent = serverLine();
  const el = document.getElementById('syncstate'); if (!el) return;
  if (!store.user) { el.textContent = ''; return; }
  if (store.conflict && !store.data?.dirty) { el.innerHTML = '<span class="warnt">Modifié aussi sur un autre appareil : la version du compte est affichée.</span> La version de ce téléphone est gardée plus bas (Versions gardées).'; return; }
  if (!store.data?.dirty) { el.innerHTML = '<span class="ok">Enregistré dans votre compte ✓</span>'; return; }
  if (!navigator.onLine) { el.textContent = 'Hors connexion : sera envoyé au retour du réseau.'; return; }
  if (store.status === 'paused') { el.innerHTML = '<span class="warnt">Synchronisation suspendue par l\'administrateur.</span><br>Vos saisies sont gardées sur ce téléphone et partiront à la reprise. Ne vous déconnectez pas d\'ici là.'; return; }
  if (store.err && !store.pushing) { el.innerHTML = `<span class="warnt">Envoi vers le compte impossible.</span><br>Détail : ${esc(store.err)}<br><button class="btn soft" data-a="resync" style="margin-top:8px">Réessayer</button>`; return; }
  el.textContent = 'Envoi en cours…';
}
window.addEventListener('online', () => { store.push(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshConfig(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') store.flush(); else if (store.user) { const before = store.data?.updatedAt; store.pull().then(() => { migrate(); if (store.data?.updatedAt !== before) render(); syncBadge(); }); } });

/** Message clair quand le serveur ne répond pas (pause du plan gratuit = code 540). */
function serverError(e, status) {
  const raw = String(e?.message || e?.code || e || '');
  if (/row-level security/i.test(raw)) return 'Envoi refusé par le serveur (maintenance, synchronisation suspendue ou compte suspendu). Vos données restent sur ce téléphone et partiront dès que possible.';
  if (status === 540 || e?.status === 540 || /paused/i.test(raw)) return 'Le serveur est en pause. Vos données restent sur ce téléphone et partiront dès sa remise en route. Prévenez le responsable de l\'application.';
  if (/fetch|network|load failed|timeout/i.test(raw) && navigator.onLine) return 'Le serveur ne répond pas pour le moment. Vos données restent sur ce téléphone et partiront dès son retour.';
  return raw || 'erreur inconnue';
}
const authError = (e) => {
  const m = String(e?.message || e || '');
  if (/INSCRIPTIONS_SUSPENDUES|saving new user/i.test(m)) return 'La création de nouveaux comptes est temporairement indisponible.';
  if (e?.status === 540 || /paused/i.test(m)) return 'Le serveur est en pause : réessayez plus tard et prévenez le responsable de l\'application.';
  if (/fetch|network|failed/i.test(m) && navigator.onLine) return 'Le serveur ne répond pas pour le moment. Réessayez dans quelques minutes.';
  if (/invalid login credentials/i.test(m)) return 'E-mail ou mot de passe incorrect.';
  if (/email not confirmed/i.test(m)) return 'Confirmez d\'abord votre e-mail : ouvrez le lien reçu par mail.';
  if (/already registered|already exists/i.test(m)) return 'Un compte existe déjà avec cet e-mail : connectez-vous.';
  if (/password should be at least|weak password/i.test(m)) return 'Mot de passe trop court : 8 caractères minimum.';
  if (/should be different/i.test(m)) return 'Le nouveau mot de passe doit être différent de l\'ancien.';
  if (/invalid.*email|email.*invalid|unable to validate email/i.test(m)) return 'Adresse e-mail invalide.';
  if (/rate limit|too many/i.test(m)) return 'Trop de tentatives : réessayez dans quelques minutes.';
  if (/fetch|network|failed/i.test(m)) return 'Pas de connexion Internet : réessayez quand le réseau revient.';
  return m || 'Une erreur est survenue.';
};

/* ====================== Outils ====================== */
const APP_URL = 'https://mesheures.willnvest.fr/'; // domaine du site depuis le 21/12/2026 (CNAME)
const APP_VERSION = '2026.12.22-v27';
/** Version lisible, affichée sur l'écran de connexion : « Version 26 · 22/12/2026 ». */
const versionLabel = () => { const m = /^(\d{4})\.(\d{2})\.(\d{2})-v(\d+)$/.exec(APP_VERSION); return m ? `Version ${m[4]} · ${m[3]}/${m[2]}/${m[1]}` : 'Version ' + APP_VERSION; };

/* ====================== Contrôle à distance (centre d'administration) ======================
   La configuration (arrêt général, message, interrupteurs) est lue dans Supabase au démarrage, toutes les minutes
   et au retour au premier plan. Elle est gardée en cache : si le serveur ne répond pas, la dernière configuration
   connue s'applique (et, sans aucune configuration connue, tout reste actif). Les blocages importants sont AUSSI
   faits côté serveur (inscription, écriture des données). */
const FEATURES = [
  ['inscription', 'L\'inscription de nouveaux comptes'], ['connexion', 'La connexion'], ['calendrier', 'Le calendrier'],
  ['saisie', 'La saisie de nouvelles heures'], ['modification', 'La modification et la suppression des heures'], ['import', 'Le collage d\'un planning'],
  ['releve', 'Le relevé d\'heures'], ['salaire', 'Le calcul et l\'affichage du salaire'], ['export_pdf', 'L\'export PDF'], ['export_excel', 'L\'export Excel'],
  ['profil', 'Le profil'], ['reglages', 'Les réglages'], ['synchronisation', 'La synchronisation avec votre compte'], ['partage', 'Le partage de l\'application'],
  ['sauvegarde', 'La copie de secours'], ['statistiques', 'La mesure d\'activité'],
];
const FEATURE_NAME = Object.fromEntries(FEATURES);
const CFG = { key: 'mes-heures:config', data: null };
try { CFG.data = JSON.parse(localStorage.getItem(CFG.key) || 'null'); } catch (e) { CFG.data = null; }
const on = (k) => CFG.data?.flags?.[k] !== false;
const inMaintenance = () => !!CFG.data?.maintenance;
async function refreshConfig() {
  if (!sb) return false;
  try {
    const q = sb.from('app_config').select('*').eq('id', 1).maybeSingle();
    const { data, error } = await Promise.race([q, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 5000))]);
    if (error || !data) return false;
    const prev = CFG.data; const changed = JSON.stringify(prev) !== JSON.stringify(data);
    CFG.data = data; try { localStorage.setItem(CFG.key, JSON.stringify(data)); } catch (e) {}
    if (changed) {
      const resumed = (prev?.maintenance && !data.maintenance) || (prev?.flags?.synchronisation === false && on('synchronisation'));
      if (resumed && store.data?.dirty) store.push();
      if (S.started && !S.busy && !MODAL.cancel) render();
    }
    return changed;
  } catch (e) { return false; } // serveur injoignable : on garde la dernière configuration connue
}
const VIEW_FEATURE = { mois: 'calendrier', salaire: 'salaire', profil: 'profil', reglages: 'reglages', releve: 'releve', coller: 'import' };
const viewFeature = (v) => (v === 'jour' ? (S.edit?.id ? 'modification' : 'saisie') : VIEW_FEATURE[v]);
const dayHas = (d) => !!D()?.shifts.some((x) => x.date === d);
/** Fonctionnalités nécessaires à chaque bouton (vérifiées avant toute action). */
const ACTION_FEATURE = {
  newday: 'saisie', addsame: 'saisie', copyfrom: 'modification', selstart: 'modification', seldel: 'modification', selcopy: 'modification', selpaste: 'modification',
  editday: 'modification', delday: 'modification', rest: 'modification', coller: 'import', analyse: 'import', savedraft: 'import',
  releve: 'releve', rpdf: ['releve', 'export_pdf'], rxlsx: ['releve', 'export_excel'], pdf: ['salaire', 'export_pdf'], xlsx: ['salaire', 'export_excel'],
  share: 'partage', backup: 'sauvegarde', unlock: 'reglages', applyagency: 'reglages', changeagency: 'profil',
};
function blockedBy(a, ds) {
  let need = ACTION_FEATURE[a];
  if (a === 'pickday') need = S.sel ? 'modification' : dayHas(ds.date) ? 'modification' : 'saisie';
  if (a === 'saveday') need = S.edit?.id ? 'modification' : 'saisie';
  return [].concat(need || []).find((k) => !on(k)) || null;
}
const offMsg = (k) => `${FEATURE_NAME[k] || 'Cette fonction'} : temporairement indisponible. Vos données sont conservées.`;
const offCard = (k) => `<section class="card attn"><h3>Temporairement indisponible</h3><p>${esc(FEATURE_NAME[k] || 'Cette fonction')} est momentanément désactivé${/^(La|L')/.test(FEATURE_NAME[k] || '') ? 'e' : ''} par l'administrateur de l'application. Vos données sont conservées ; les autres fonctions restent utilisables.</p></section>`;

/* Mesure d'activité et parrainage (voir la page Confidentialité). */
function deviceInfo() {
  const ua = navigator.userAgent || '';
  if (/android/i.test(ua)) return ['android', (ua.match(/Android [\d.]+/) || [''])[0]];
  if (/iphone|ipad|ipod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return ['ios', 'iOS ' + ((ua.match(/OS (\d+[_\d]*)/) || ['', ''])[1].replace(/_/g, '.'))];
  return ['web', ''];
}
async function track(kind, ref) {
  if (!sb || !store.user) return;
  try {
    const [dv, os] = deviceInfo();
    const { data, error } = await sb.rpc('track_activity', { p_kind: kind, p_device: dv, p_os: os, p_version: APP_VERSION, p_agency: D()?.agency || null, p_ref: ref || null });
    if (error || !data) return;
    const was = S.reg?.status; S.reg = data;
    try { localStorage.setItem('mes-heures:reg:' + store.user.id, JSON.stringify(data)); } catch (e) {}
    if ((was === 'suspendu') !== (data.status === 'suspendu')) render(); // ne redessine (et n'efface une saisie) que si la suspension change
  } catch (e) {}
}
/* ====================== Identité obligatoire (nom, prénom, téléphone, n° d'intérimaire, agence) ======================
   Enregistrée dans le registre du serveur (fonction update_my_profile, qui ne peut écrire que la ligne du compte connecté)
   et dans les données du compte. Le profil n'est « complet » qu'une fois l'enregistrement CONFIRMÉ par le serveur. */
const AGENCES = [['accesud', 'Accesud'], ['adecco', 'Adecco'], ['manpower', 'Manpower'], ['autre', 'Autre agence']];
const tidy = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
/** Téléphone : « 06 12 34 56 78 », « +33 6… » ou numéro international « +… ». Renvoie la forme propre, ou null. */
function normPhone(v) {
  const raw = tidy(v).replace(/[\s.()-]/g, '');
  const nat = raw.replace(/^(\+|00)33(?=[1-9]\d{8}$)/, '0');
  if (/^0[1-9]\d{8}$/.test(nat)) return nat.replace(/(\d{2})(?=\d)/g, '$1 ');
  if (/^(\+|00)[1-9]\d{7,14}$/.test(raw)) return raw.replace(/^00/, '+');
  return null;
}
/** Valeurs actuelles de l'identité (données du compte, ou formulaire d'inscription pour un nouveau compte). */
function identity(d = D()) {
  const pr = d?.profile || {}; const m = store.user?.user_metadata || {};
  return { prenom: tidy(d?.name || m.first_name), nom: tidy(pr.nom || m.last_name), tel: tidy(pr.tel || m.phone), matricule: tidy(pr.matricule || m.interim_number),
    agence: d?.agency || m.agency || '', agenceNom: tidy(pr.agenceNom || m.agency_name) };
}
/** Contrôle des 5 informations obligatoires. Renvoie { champ: message } (vide = tout est bon). */
function identityErrors(v) {
  const e = {}; const nameRe = /^[\p{L}][\p{L}' ’.-]*$/u;
  if (!v.prenom) e.prenom = 'Indiquez votre prénom.'; else if (v.prenom.length > 60 || !nameRe.test(v.prenom)) e.prenom = 'Prénom : lettres, espaces, apostrophes et tirets seulement.';
  if (!v.nom) e.nom = 'Indiquez votre nom.'; else if (v.nom.length > 60 || !nameRe.test(v.nom)) e.nom = 'Nom : lettres, espaces, apostrophes et tirets seulement.';
  if (!v.tel) e.tel = 'Indiquez votre numéro de téléphone.'; else if (!normPhone(v.tel)) e.tel = 'Téléphone invalide : ex. 06 12 34 56 78 ou +33 6 12 34 56 78.';
  if (!v.matricule) e.matricule = 'Indiquez votre numéro d\'intérimaire (il figure sur vos bulletins).'; else if (v.matricule.length > 30 || !/^[\p{L}\d][\p{L}\d ./-]*$/u.test(v.matricule)) e.matricule = 'N° d\'intérimaire : lettres, chiffres, espaces, points, tirets ou /.';
  if (!AGENCES.some(([k]) => k === v.agence)) e.agence = 'Choisissez votre agence d\'intérim.';
  else if (v.agence === 'autre' && (v.agenceNom.length < 2 || v.agenceNom.length > 60)) e.agenceNom = 'Indiquez le nom de votre agence.';
  return e;
}
const identityOk = (d = D()) => !!d?.identiteOk && !Object.keys(identityErrors(identity(d))).length;
const identitySig = (v) => [v.prenom, v.nom, v.tel, v.matricule, v.agence, v.agence === 'autre' ? v.agenceNom : ''].join('|');
/** Envoie l'identité au serveur. Ne marque le profil complet qu'après confirmation. */
async function saveIdentity() {
  const v = identity(); const err = identityErrors(v);
  if (Object.keys(err).length) return { ok: false, msg: Object.values(err)[0] };
  if (!sb || !store.user) return { ok: false, msg: 'Pas de connexion au serveur.' };
  try {
    const call = sb.rpc('update_my_profile', { p_first: v.prenom, p_last: v.nom, p_phone: normPhone(v.tel), p_interim: v.matricule, p_agency: v.agence, p_agency_name: v.agence === 'autre' ? v.agenceNom : null });
    const { data, error } = await Promise.race([call, new Promise((_, no) => setTimeout(() => no(new Error('délai dépassé')), 12000))]);
    if (error || !data?.ok) throw error || new Error('refus');
    const d = D(); d.identiteOk = d.identiteOk || new Date().toISOString(); delete d.identitePending; save();
    try { localStorage.setItem('mes-heures:registre:' + store.user.id, identitySig(v)); } catch (e) {}
    return { ok: true };
  } catch (e) {
    const m = String(e?.message || e);
    if (/Could not find the function|PGRST202|function .*update_my_profile.* does not exist/i.test(m)) return { ok: false, missing: true, msg: 'Serveur pas encore mis à jour.' };
    return { ok: false, msg: /CHAMP_INVALIDE/.test(m) ? 'Le serveur a refusé une information : vérifiez les champs.' : 'Enregistrement impossible pour le moment (connexion au serveur). Vos informations sont gardées sur ce téléphone : touchez « Réessayer ».' };
  }
}
/** Après une modification (ou une agence changée) : renvoi au registre si nécessaire, sans bloquer l'application. */
async function syncRegistry() {
  if (!sb || !store.user || !D()) return;
  const v = identity(); if (Object.keys(identityErrors(v)).length) return;
  const k = 'mes-heures:registre:' + store.user.id;
  try { if (D().identiteOk && localStorage.getItem(k) === identitySig(v)) return; } catch (e) {}
  const r = await saveIdentity(); if (!r.ok && D()) { D().identitePending = true; save(); if (r.missing) S.idServerMissing = true; }
}
/** Accès administrateur : bouton visible seulement si le SERVEUR confirme que ce compte figure dans la liste des administrateurs. */
async function checkAdmin() {
  if (!sb || !store.user) { S.isAdmin = false; return; }
  try { const { data, error } = await sb.rpc('admin_whoami', { p_login: false }); const was = !!S.isAdmin; S.isAdmin = !error && data?.listed === true; if (was !== S.isAdmin && S.started && !S.busy && !MODAL.cancel && S.view === 'reglages') render(); } catch (e) { S.isAdmin = false; }
}
/** Lien de partage UNIQUE, identique pour tous les comptes (plus de lien personnel ni de parrainage). */
const SHARE_URL = 'https://mesheures.willnvest.fr/partage';
/** Ancien lien personnel (?r=CODE) encore en circulation : ouvert normalement, sans parrainage ni comptage ; le code est retiré de l'adresse. */
function captureReferral() {
  try {
    localStorage.removeItem('mes-heures:parrain');
    const u = new URL(location.href); if (!u.searchParams.has('r')) return;
    u.searchParams.delete('r'); history.replaceState(history.state, '', u.pathname + u.search + u.hash);
  } catch (e) {}
}
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const H = (m) => formatDuration(m);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const num = (v) => Number(String(v).replace(',', '.').replace(/[^\d.-]/g, ''));
const fr = (n) => String(n).replace('.', ',');
const dayLong = (iso) => { const s = `${FR_WEEKDAYS[weekdayOf(iso)]} ${+iso.slice(8, 10)} ${FR_MONTHS[+iso.slice(5, 7) - 1]}`; return s[0].toUpperCase() + s.slice(1); };
const dayShort = (iso) => `${FR_WEEKDAYS_SHORT[weekdayOf(iso)]} ${iso.slice(8, 10)}`;
/** « 1 », « 1,5 », « 1h30 », « 1:30 », « 0h45 » → minutes (null si illisible). */
function parseHours(txt) {
  const s = String(txt || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!s || s === '0') return 0;
  let m = /^(\d{1,2})(?:[h:](\d{1,2})?)?$/.exec(s);
  if (m) { const mi = m[2] ? +m[2] : 0; return mi < 60 ? +m[1] * 60 + mi : null; }
  m = /^(\d{1,2})[.,](\d{1,2})$/.exec(s);
  if (m) return Math.round(num(s) * 60);
  m = /^(\d{1,3})(?:min|mn|m)$/.exec(s);
  return m ? +m[1] : null;
}
const hoursText = (min) => (min ? `${Math.floor(min / 60)}h${min % 60 ? pad(min % 60) : ''}` : '');
const whenOf = (br) => (br || []).find((b) => b.when)?.when || null;
const pauseBreaks = (min, when) => (min ? [{ durationMin: min, normalRate: true, when }] : []);
const whenField = (attr, when) => `<fieldset class="when"><legend>La pause est prise :</legend><label class="radio"><input type="radio" ${attr} value="avant22" ${when === 'avant22' ? 'checked' : ''}> avant 22h</label><label class="radio"><input type="radio" ${attr} value="apres22" ${when === 'apres22' ? 'checked' : ''}> après 22h</label></fieldset>`;
const PAUSE_HELP = '<p class="small">La pause est retirée comme une heure normale. Prise après 22h, elle n\'enlève qu\'1 heure de salaire, pas 2 : vos heures de nuit restent payées double.</p>';
const pauseMin = (br) => (br || []).reduce((a, b) => a + (b.durationMin || (b.start && b.end ? ((parseHHMM(b.end) - parseHHMM(b.start) + 1440) % 1440) : 0)), 0);
let toastT;
function toast(msg, bad) { const t = $('#toast'); t.textContent = msg; t.className = 'show' + (bad ? ' bad' : ''); clearTimeout(toastT); toastT = setTimeout(() => (t.className = ''), 3500); }
/** Fenêtre de confirmation. o.html : détails (liste des changements) ; o.word : mot à recopier pour valider une action définitive. */
function ask(title, text, ok, danger, o = {}) {
  return new Promise((res) => {
    const m = $('#modal');
    m.innerHTML = `<div class="sheet"><h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ''}${o.html || ''}${o.word ? `<label>Pour confirmer, écrivez ${o.word}<input id="askword" autocomplete="off" autocapitalize="characters" spellcheck="false"></label>` : ''}<div class="two"><button class="btn line" data-r="0">${esc(o.cancel || 'Annuler')}</button><button class="btn ${danger ? 'red' : ''}" data-r="1" ${o.word ? 'disabled' : ''}>${esc(ok)}</button></div></div>`;
    m.className = 'show'; guardOn('modal'); MODAL.cancel = () => { m.className = ''; MODAL.cancel = null; res(false); };
    const w = $('#askword'); if (w) w.oninput = () => { m.querySelector('[data-r="1"]').disabled = w.value.trim().toUpperCase() !== o.word; };
    m.onclick = (e) => { const r = e.target.closest('[data-r]'); if (!r && e.target !== m) return; if (r?.disabled) return; m.className = ''; MODAL.cancel = null; guardOff('modal'); res(r?.dataset.r === '1'); };
  });
}
const MODAL = { cancel: null };
/** Demande le mot de passe du compte dans une fenêtre (renvoie le texte, ou null). */
function askPassword() {
  return new Promise((res) => {
    const m = $('#modal');
    m.innerHTML = `<div class="sheet"><h3>Mot de passe du compte</h3><p class="small">Pour confirmer que c'est bien vous.</p><input id="askpw" type="password" autocomplete="current-password"><div class="two"><button class="btn line" data-r="0">Annuler</button><button class="btn" data-r="1">Valider</button></div></div>`;
    m.className = 'show'; guardOn('modal'); MODAL.cancel = () => { m.className = ''; MODAL.cancel = null; res(null); };
    m.onclick = (e) => { const r = e.target.closest('[data-r]'); if (!r) return; const v = $('#askpw').value; m.className = ''; MODAL.cancel = null; guardOff('modal'); res(r.dataset.r === '1' && v ? v : null); };
  });
}
/** Menu ou choix à plusieurs boutons. items : [valeur, libellé, classe?]. Renvoie la valeur choisie, ou null (Fermer / Retour). */
function choose(title, text, items, o = {}) {
  return new Promise((res) => {
    const m = $('#modal');
    m.innerHTML = `<div class="sheet menu"><h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ''}${o.html || ''}${items.map(([v, l, c]) => `<button class="btn ${c || 'soft'}" data-r="${esc(v)}">${esc(l)}</button>`).join('')}<button class="btn line" data-r="">${esc(o.cancel || 'Fermer')}</button></div>`;
    m.className = 'show'; guardOn('modal'); MODAL.cancel = () => { m.className = ''; MODAL.cancel = null; res(null); };
    m.onclick = (e) => { const r = e.target.closest('[data-r]'); if (!r && e.target !== m) return; m.className = ''; MODAL.cancel = null; guardOff('modal'); res(r?.dataset.r || null); };
  });
}
/** Message avec bouton « Annuler » pendant 8 secondes (protection contre les suppressions accidentelles). */
function toastUndo(msg, undo) {
  const t = $('#toast'); t.innerHTML = `<span>${esc(msg)}</span><button type="button">Annuler</button>`; t.className = 'show act';
  t.querySelector('button').onclick = () => { clearTimeout(toastT); t.className = ''; undo(); };
  clearTimeout(toastT); toastT = setTimeout(() => (t.className = ''), 8000);
}
async function download(name, blob) {
  try { const dl = await claude.use('downloads'); if (dl) { await dl.save({ filename: name, data: blob }); return; } } catch (e) { if (e?.code) return; }
  try { const url = URL.createObjectURL(blob); const l = document.createElement('a'); l.href = url; l.download = name; document.body.appendChild(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000); }
  catch (e) { toast('Le téléchargement n\'est pas possible ici.', true); }
}

/* ====================== Données ====================== */
/* Mode confidentialité des salaires : un seul état partagé par tous les écrans. Uniquement de l'AFFICHAGE :
   aucun calcul, aucune donnée, aucun export n'est modifié. Préférence gardée sur ce téléphone seulement. */
const PRIV = { k: 'mes-heures:montants', get pref() { try { return localStorage.getItem(this.k + ':demarrage') || 'masque'; } catch (e) { return 'masque'; } } };
const MASK = '•••••••';
function startHidden() { try { return PRIV.pref === 'masque' ? true : localStorage.getItem(PRIV.k + ':etat') !== 'visible'; } catch (e) { return true; } }
/** Montant pour l'écran : masqué si le mode confidentialité est actif. (Les exports utilisent euros() directement.) */
const M = (c) => (S.hide ? `<span class="masked" aria-label="montant masqué">${MASK}</span>` : euros(c));
const maskText = (t) => (S.hide ? String(t).replace(/[−-]?\s?\d[\d\s  ]*,\d{2}\s?€/g, `${MASK} €`) : t);
const EYE_OPEN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7c2 0 3.8.7 5.2 1.6M22 12s-3.6 7-10 7c-2 0-3.8-.7-5.2-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="M3 3l18 18"/></svg>';
const eyeBtn = () => `<button type="button" class="eye" data-a="eye" aria-pressed="${S.hide}" aria-label="${S.hide ? 'Afficher les montants' : 'Masquer les montants'}" title="${S.hide ? 'Afficher les montants' : 'Masquer les montants'}">${S.hide ? EYE_OFF : EYE_OPEN}</button>`;
const S = { view: 'mois', ym: { y: new Date().getFullYear(), m: new Date().getMonth() + 1 }, draft: null, edit: null, week: mondayOf(today()), hide: true };
S.hide = startHidden();
const D = () => store.data;
const versions = () => D().params;
const current = () => resolveParams(versions(), today());
/** Moteur de paie détaillé : interrupteur du centre d'administration (éteint par défaut, activable et réversible). */
const detailOn = () => CFG.data?.flags?.moteur_detaille === true;
const adjKey = () => `${S.ym.y}-${S.ym.m}`;
function month() { return computeMonth(D().shifts, versions(), S.ym.y, S.ym.m, { detail: detailOn(), adjust: (D().adjust || {})[adjKey()] || null }); }
function save() { store.save(); }
const clone = (o) => JSON.parse(JSON.stringify(o));
/** Garde une copie des réglages avant chaque changement, pour « Annuler ma dernière modification ». */
function keepUndo(what, changes = []) {
  const d = D(); const at = Date.now();
  d.undo = { params: clone(d.params), agency: d.agency, interim: d.interim, at, what };
  d.history = (d.history || []).concat({ at, what, changes }).slice(-100); // historique des modifications de paramètres
}
/** Nouvelle version des réglages, valable à partir du mois en cours (les mois passés gardent leurs calculs). */
const monthStart = () => today().slice(0, 8) + '01';
/** Choix de la portée d'un changement : tous les mois (correction, tout est recalculé) ou à partir d'une date. */
const scopeHtml = (fromLabel = 'À partir de ce mois-ci seulement') => `<fieldset class="scope"><legend>Appliquer à</legend>
  <label class="check"><input type="radio" name="scope" value="all" checked> Tous mes mois<span class="hint">Corrige aussi les mois passés : tous vos montants sont recalculés à partir de vos heures.</span></label>
  <label class="check"><input type="radio" name="scope" value="from"> ${fromLabel}<span class="hint">Les mois passés gardent leurs calculs.</span></label></fieldset>`;
const readScope = () => document.querySelector('#modal input[name=scope]:checked')?.value || 'all';
const scopeText = (sc, from) => (sc === 'all' ? 'appliqué à tous les mois' : `à partir du ${formatDateFR(from || monthStart())}`);
function addVersion(p, from = monthStart()) {
  p.validFrom = from; D().params = versions().filter((v) => v.validFrom !== from).concat(p);
}
/** Réglages de référence de l'agence (pour signaler un écart), ou null si l'agence n'est pas encore définie. */
function agencyRef() { const k = current().agency || D().agency; const ag = AGENCIES[k]; if (!ag?.rules) return null; const r = clone(current()); applyRules(r, k); return { name: ag.name, p: r }; }
const STACK = { max: 'une seule majoration (la nuit l\'emporte)', priority: 'une seule majoration (la nuit l\'emporte)', nightCumulative: 'la nuit s\'ajoute au dimanche / férié', additive: 'toutes s\'additionnent' };
const pc = (v) => `${fr(v)} %`;
const SETTINGS = [
  ['Dimanche', (p) => p.premiums.sundayPct, pc, true, (v, p) => { v.premiums.sundayPct = p.premiums.sundayPct; }],
  ['Jour férié', (p) => p.premiums.holidayPct, pc, true, (v, p) => { v.premiums.holidayPct = p.premiums.holidayPct; }],
  ['Nuit', (p) => p.premiums.nightPct, pc, true, (v, p) => { v.premiums.nightPct = p.premiums.nightPct; }],
  ['Samedi', (p) => p.premiums.saturdayPct ?? 100, pc, true, (v, p) => { v.premiums.saturdayPct = p.premiums.saturdayPct; }],
  ['Plusieurs majorations', (p) => (p.premiums.stacking === 'priority' ? 'max' : p.premiums.stacking), (v) => STACK[v] || v, true, (v, p) => { v.premiums.stacking = p.premiums.stacking; v.premiums.priority = [...p.premiums.priority]; }],
  ['Heures de nuit', (p) => `${p.night.start} à ${p.night.end}`, (v) => v.replace(/:/g, 'h'), true, (v, p) => { v.night = { ...p.night }; }],
  ['Pauses', (p) => !!p.breaksPaid, (v) => (v ? 'payées' : 'déduites'), true, (v, p) => { v.breaksPaid = p.breaksPaid; }],
  ['Début compté à l\'heure pleine', (p) => !!p.startRoundUpToHour, (v) => (v ? 'oui' : 'non'), true, (v, p) => { v.startRoundUpToHour = p.startRoundUpToHour; }],
  ['Heures sup', (p) => !!p.overtime.enabled, (v) => (v ? 'comptées' : 'non comptées'), true, (v, p) => { v.overtime.enabled = p.overtime.enabled; }],
  ['Heures sup à partir de', (p) => p.overtime.weeklyThresholdHours, (v) => `${fr(v)} h/sem.`, true, (v, p) => { v.overtime.weeklyThresholdHours = p.overtime.weeklyThresholdHours; }],
  ['Heures sup, 1re tranche', (p) => p.overtime.tranches[0]?.ratePct, pc, true, (v, p) => { v.overtime.tranches = clone(p.overtime.tranches); }],
  ['Heures sup, 2e tranche', (p) => p.overtime.tranches[1]?.ratePct, pc, true, (v, p) => { v.overtime.tranches = clone(p.overtime.tranches); }],
  ['Taux IFM', (p) => p.interim.ifmPct, pc, true, (v, p) => { v.interim.ifmPct = p.interim.ifmPct; }],
  ['Taux congés payés', (p) => p.interim.iccpPct, pc, true, (v, p) => { v.interim.iccpPct = p.interim.iccpPct; }],
  ['Cotisations sociales', (p) => p.net.contributionsPct, pc, true, (v, p) => { v.net.contributionsPct = p.net.contributionsPct; }],
  ['Impôt à la source', (p) => p.net.withholdingTaxPct, pc, false, (v, p) => { v.net.withholdingTaxPct = p.net.withholdingTaxPct; }],

];

/* ====================== Écrans ====================== */
const V = {};

/* ====================== Agences d'intérim (réglages prédéfinis) ====================== */
// Pour ajouter une agence : une entrée ici. Les personnes qui ont choisi cette agence et n'ont pas
// modifié leurs réglages reçoivent automatiquement la nouvelle version (champ « version »).
// Chaque agence a un profil de règles DÉCLARATIF (pas de code) et un statut de validation par groupe de règles.
// Pour intégrer des règles confirmées par un bulletin + un relevé du même mois : remplir « rules », « sources »,
// les statuts de « groups », et augmenter « version ». Les salariés qui n'ont pas modifié leurs réglages
// reçoivent automatiquement les nouvelles règles, et tous leurs mois sont recalculés.
// Statuts : non_renseigne · provisoire · a_verifier · verifie (contrôlé sur justificatifs) · valide (plusieurs mois).
/** Comptage des heures et majorations d'Accesud (vérifiés sur le bulletin et le relevé d'octobre 2026). */
const ACCESUD_COUNTING = {
  night: { start: '22:00', end: '05:00' },
  premiums: { nightPct: 200, sundayPct: 200, holidayPct: 200, saturdayPct: 150, stacking: 'max', priority: ['night', 'holiday', 'sunday', 'saturday'] },
  overtime: { enabled: false },
  breaksPaid: false, startRoundUpToHour: true,
};
/** Valeurs de paie PROVISOIRES quand aucun justificatif n'existe : IFM et congés payés au minimum légal (10 %,
 *  art. L1251-32 et L1251-19), cotisations à 22 % (ordre de grandeur, pas une règle). Rien n'est repris d'Accesud ici. */
const PROVISIONAL_PAY = { interim: { ifmEnabled: false, iccpEnabled: false, ifmPct: 10, iccpPct: 10 }, net: { contributionsPct: 22 } };
const RULE_GROUPS = [
  ['comptage', 'Comptage des heures (pauses, début à l\'heure pleine)'], ['majorations', 'Majorations (nuit, dimanche, férié, samedi)'],
  ['heuresSup', 'Heures supplémentaires'], ['interim', 'IFM et congés payés'], ['cotisations', 'Cotisations salariales'],
];
/** Taux de cotisations salariales de référence (v24) : calibré sur le bulletin Accesud de novembre 2026
 *  (brut 2 966,85 €, net avant impôt 2 375,20 €). Ce n'est PAS une règle légale : il dépend de l'agence et du salarié. */
const COTIS_REF = 19.94;
const provisionalAgency = (name) => ({
  name, version: 2, status: 'provisoire', sources: [], // en attente : bulletin de paie + relevé d'heures du même mois
  groups: { comptage: 'provisoire', majorations: 'provisoire', heuresSup: 'provisoire', interim: 'provisoire', cotisations: 'provisoire' },
  why: { comptage: 'repris d\'Accesud en attendant les justificatifs', majorations: 'repris d\'Accesud en attendant les justificatifs', heuresSup: 'repris d\'Accesud en attendant les justificatifs', interim: 'minimum légal (10 %) en attendant un bulletin', cotisations: 'taux d\'Accesud (19,94 %) repris en attendant un bulletin de cette agence' },
  rules: { ...clone(ACCESUD_COUNTING), ...clone(PROVISIONAL_PAY), net: { contributionsPct: COTIS_REF } },
});
const AGENCIES = {
  accesud: {
    name: 'Accesud', version: 2, status: 'verifie',
    sources: ['bulletin de paie d\'octobre 2026', 'relevé mensuel d\'heures Accesud d\'octobre 2026', 'bulletin de paie de novembre 2026 (cotisations)'],
    groups: { comptage: 'verifie', majorations: 'verifie', heuresSup: 'verifie', interim: 'a_verifier', cotisations: 'verifie' },
    why: { interim: 'taux de 10 % pas encore vu sur un bulletin de fin de mission', cotisations: '19,94 % calibré sur le bulletin de novembre 2026' },
    // v1 : 17,9 % (octobre 2026). v2 : 19,94 % (novembre 2026).
    rules: { ...clone(ACCESUD_COUNTING), interim: { ifmEnabled: false, iccpEnabled: false, ifmPct: 10, iccpPct: 10 }, net: { contributionsPct: COTIS_REF } },
  },
  adecco: provisionalAgency('Adecco'),     // en attente : relevé détaillé + bulletin d'un collègue
  manpower: provisionalAgency('Manpower'), // aucun document pour l'instant
  autre: { name: 'Autre agence', version: 0, status: 'non_renseigne', sources: [], groups: {}, why: {}, rules: null },
};
/** Agence « autre » sans aucune règle connue : uniquement des minimums du Code du travail, aucune majoration de nuit,
 *  dimanche ou férié. Heures sup +25 % de la 36e à la 43e heure, +50 % au-delà (L3121-36) ; nuit 21h-6h (L3122-2). */
const PROVISIONAL = {
  night: { start: '21:00', end: '06:00' },
  premiums: { nightPct: 100, sundayPct: 100, holidayPct: 100, saturdayPct: 100, stacking: 'max', priority: ['night', 'holiday', 'sunday', 'saturday'] },
  overtime: { enabled: true, weeklyThresholdHours: 35, tranches: [{ upToHours: 43, ratePct: 125 }, { upToHours: null, ratePct: 150 }], stacking: 'additive' },
  breaksPaid: false, startRoundUpToHour: false, ...clone(PROVISIONAL_PAY),
};
/** Référentiel des règles de comptage et de paie globales (SENTINEL 2.0, lot D), même format que REFERENTIEL_PAIE (moteur).
 *  « groupe » = groupe de règles affiché dans Réglages ; referentielComptageEcarts() vérifie valeurs et statuts. */
const SRC_ACC = 'bulletin et relevé d\'heures Accesud d\'octobre 2026 ; brut de novembre 2026 reconstitué au centime (nuits, dimanches, samedis, 11 novembre travaillés)';
const REFERENTIEL_COMPTAGE = [
  ...[['nuit', 'Plage de nuit', '22:00-05:00', 'majorations', (r) => r.night.start + '-' + r.night.end], ['maj_nuit', 'Majoration de nuit', 200, 'majorations', (r) => r.premiums.nightPct],
      ['maj_dimanche', 'Majoration du dimanche', 200, 'majorations', (r) => r.premiums.sundayPct], ['maj_ferie', 'Majoration des jours fériés', 200, 'majorations', (r) => r.premiums.holidayPct],
      ['maj_samedi', 'Samedi payé en « Hrs Sup 150 % »', 150, 'majorations', (r) => r.premiums.saturdayPct], ['cumul', 'Une seule majoration par heure (la nuit l\'emporte)', 'max', 'majorations', (r) => r.premiums.stacking],
      ['pauses', 'Pauses non payées', false, 'comptage', (r) => r.breaksPaid], ['debut', 'Début compté à l\'heure pleine', true, 'comptage', (r) => r.startRoundUpToHour],
      ['hs_hebdo', 'Pas d\'heures sup à la semaine (seulement le samedi)', false, 'heuresSup', (r) => r.overtime.enabled]]
    .flatMap(([k, regle, valeur, groupe, lire]) => [
      { id: 'accesud:' + k, agence: 'accesud', groupe, regle, valeur, lire, du: '2026-10-14', source: SRC_ACC, statut: 'confirmee', verifieLe: '2026-12-15' },
      ...['adecco', 'manpower'].map((a) => ({ id: a + ':' + k, agence: a, groupe, regle, valeur, lire, du: null, source: 'repris d\'Accesud en attendant un relevé et un bulletin de l\'agence', statut: 'provisoire', verifieLe: null }))]),
  { id: 'accesud:ifm', agence: 'accesud', groupe: 'interim', regle: 'IFM et congés payés (minimum légal, art. L1251-32 et L1251-19)', valeur: 10, lire: (r) => r.interim.ifmPct, du: null, source: 'Code du travail ; pas encore vu sur un bulletin de fin de mission', statut: 'provisoire', verifieLe: null },
  { id: 'accesud:cotisations', agence: 'accesud', groupe: 'cotisations', regle: 'Taux global de cotisations salariales', valeur: COTIS_REF, lire: (r) => r.net.contributionsPct, du: '2026-11-01', source: 'bulletin Accesud de novembre 2026 (brut 2 966,85 €, net avant impôt 2 375,20 €)', statut: 'deduite', verifieLe: '2026-12-15' },
  ...['adecco', 'manpower'].flatMap((a) => [
    { id: a + ':ifm', agence: a, groupe: 'interim', regle: 'IFM et congés payés (minimum légal)', valeur: 10, lire: (r) => r.interim.ifmPct, du: null, source: 'Code du travail, art. L1251-32 et L1251-19', statut: 'provisoire', verifieLe: null },
    { id: a + ':cotisations', agence: a, groupe: 'cotisations', regle: 'Taux global de cotisations salariales', valeur: COTIS_REF, lire: (r) => r.net.contributionsPct, du: null, source: 'repris d\'Accesud (aucun bulletin de l\'agence)', statut: 'provisoire', verifieLe: null }]),
];
/** Détail du référentiel pour l'agence : chaque règle avec son statut, sa source et sa date de vérification (aucune n'est présentée plus sûre qu'elle n'est). */
function refDetails(key) {
  const bar = ['accesud'].includes(key) ? key : 'commun';
  const rows = [...REFERENTIEL_COMPTAGE.filter((r) => r.agence === key), ...REFERENTIEL_PAIE.filter((r) => r.agence === bar)];
  if (!rows.length) return '';
  const cls = { confirmee: 'ok', deduite: 'ok', provisoire: 'warn', inconnue: 'bad' };
  return `<details><summary class="small">Détail des règles : statut, source, vérification (${rows.length})</summary>${rows.map((r) => `<div class="ln"><div><b>${esc(r.regle)}</b><small>${esc(r.source)}${r.verifieLe ? ' · vérifiée le ' + esc(r.verifieLe.split('-').reverse().join('/')) : ''}</small></div><span class="badge ${cls[r.statut]}">${esc(STATUTS_REGLE[r.statut])}</span></div>`).join('')}
    <p class="small">Confirmée : lue sur un document réel et recalculée au centime. Déduite : calculée à partir d'un document ou d'un taux légal. Provisoire : valeur d'attente. Inconnue : non comptée.</p></details>`;
}
const RANG_STATUT = { confirmee: 3, deduite: 2, provisoire: 1, inconnue: 0 };
/** Écarts entre le référentiel et les règles réellement utilisées, et statuts trop optimistes dans Réglages. */
function referentielComptageEcarts() {
  const e = [];
  for (const r of REFERENTIEL_COMPTAGE) {
    const ag = AGENCIES[r.agence]; if (!ag?.rules) { e.push(r.id + ' : agence sans règles'); continue; }
    if (JSON.stringify(r.lire(ag.rules)) !== JSON.stringify(r.valeur)) e.push(r.id + ' : valeur différente de celle utilisée (' + JSON.stringify(r.lire(ag.rules)) + ')');
    const g = ag.groups[r.groupe]; // un groupe « vérifié » ne peut pas contenir de règle provisoire ou inconnue
    if (['verifie', 'valide'].includes(g) && RANG_STATUT[r.statut] < 2) e.push(r.id + ' : groupe « ' + r.groupe + ' » affiché vérifié avec une règle ' + r.statut);
    if (r.statut !== 'inconnue' && r.statut !== 'provisoire' && (!r.du || !r.verifieLe)) e.push(r.id + ' : date d\'effet ou de vérification manquante');
  }
  return e;
}
const STATUS = {
  non_renseigne: ['Non renseigné', 'bad', () => 'Aucune règle de paie de cette agence n\'est connue. L\'application utilise des paramètres provisoires : minimums légaux seulement (heures sup +25 % / +50 % au-delà de 35 h, IFM et congés payés 10 %), sans majoration de nuit, dimanche ou férié. Les montants sont provisoires : réglez les majorations d\'après votre bulletin.'],
  provisoire: ['Provisoire', 'warn', (ag) => `Les règles propres à ${ag.name} ne sont pas encore vérifiées. En attendant le relevé d'heures et le bulletin, le comptage des heures et les majorations reprennent ceux d'Accesud ; l'IFM, les congés payés et les cotisations sont des valeurs provisoires. Les montants sont donc provisoires.`],
  a_verifier: ['À vérifier', 'warn', () => 'Des règles ont été saisies mais pas encore confirmées par un bulletin. Les montants sont provisoires.'],
  verifie: ['Vérifié sur justificatifs', 'ok', () => 'Règles contrôlées sur des documents réels. Une vérification sur un deuxième mois reste prévue.'],
  valide: ['Validé', 'ok', () => 'Règles contrôlées sur plusieurs bulletins.'],
};
/** Fiabilité des règles d'une version de réglages. */
function reliabilityOf(p) {
  const key = p.agency || D()?.agency || 'autre'; const ag = AGENCIES[key] || AGENCIES.autre;
  const st = ag.rules ? ag.status : 'non_renseigne';
  return { key, ag, st, label: STATUS[st][0], cls: STATUS[st][1], text: STATUS[st][2](ag), provisional: ['non_renseigne', 'provisoire', 'a_verifier'].includes(st), custom: !!p.custom };
}
const badge = (r) => `<span class="badge ${r.cls}">${esc(r.label)}</span>`;
const stBadge = (st) => `<span class="badge ${STATUS[st][1]}">${esc(STATUS[st][0])}</span>`;
/** Statut de chaque groupe de règles d'une agence (affiché dans Réglages). */
const groupList = (ag) => RULE_GROUPS.map(([k, l]) => { const st = ag.rules ? (ag.groups[k] || 'non_renseigne') : 'non_renseigne'; return `<div class="ln"><div><b>${esc(l)}</b>${ag.why?.[k] ? `<small>${esc(ag.why[k])}</small>` : ''}</div>${stBadge(st)}</div>`; }).join('');
/** Applique les règles d'une agence à une version de réglages (taux horaire, primes et impôt à la source conservés). */
function applyRules(p, key) {
  const ag = AGENCIES[key] || AGENCIES.autre; const R = clone(ag.rules || PROVISIONAL);
  p.night = R.night; p.premiums = { ...p.premiums, ...R.premiums };
  p.overtime = { ...p.overtime, ...R.overtime }; p.breaksPaid = R.breaksPaid; p.startRoundUpToHour = R.startRoundUpToHour;
  p.interim = { ...p.interim, ...R.interim }; p.net = { ...p.net, ...R.net };
  if (!p.indemnities) p.indemnities = [];
  p.agency = key; p.agencyVersion = ag.version; p.custom = false;
}
/** Première installation : règles de l'agence sur l'unique version. */
function applyAgency(d) { for (const p of d.params) applyRules(p, d.agency || 'autre'); }
const agencyOptions = (sel) => Object.entries(AGENCIES).map(([k, a]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${a.name}${a.status === 'provisoire' ? ' (règles provisoires)' : a.rules ? '' : ' (règles non renseignées)'}</option>`).join('');

/* ====================== Verrouillage de l'application (empreinte, visage ou code du téléphone) ======================
   Technique : WebAuthn, l'authentification intégrée au téléphone, seule disponible pour une application web (PWA).
   Mes heures ne voit JAMAIS d'image du visage ni d'empreinte : le téléphone vérifie lui-même et renvoie seulement
   une signature « reconnu », que l'application contrôle avec la clé publique enregistrée à l'activation.
   Rien de biométrique n'est envoyé au serveur. Secours : le code du téléphone (proposé par le système), ou le mot de passe du compte. */
const LOCK = { avail: null, last: Date.now(), hiddenAt: null, fails: 0, auto: false, busy: false };
const DELAYS = [[0, 'Immédiatement (dès que l\'application passe en arrière-plan)'], [60, 'Après 1 minute'], [300, 'Après 5 minutes'], [900, 'Après 15 minutes']];
const b64u = {
  enc: (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  dec: (t) => { const x = t.replace(/-/g, '+').replace(/_/g, '/'); return Uint8Array.from(atob(x + '='.repeat((4 - (x.length % 4)) % 4)), (c) => c.charCodeAt(0)); },
};
const lockKey = () => 'mes-heures:verrou:' + (store.user?.id || '');
function lockCfg() { try { return store.user ? JSON.parse(localStorage.getItem(lockKey()) || 'null') : null; } catch (e) { return null; } }
function setLockCfg(c) { try { if (c) localStorage.setItem(lockKey(), JSON.stringify(c)); else localStorage.removeItem(lockKey()); } catch (e) {} }
/** Verrou voulu : activé sur ce téléphone, ou activé sur le compte (une préférence locale effacée ne suffit pas à l'enlever). */
const lockWanted = () => !!store.user && (!!lockCfg() || D()?.verrou === true);
const lockDelay = () => { const d = lockCfg()?.delay; return DELAYS.some(([v]) => v === d) ? d : 60; };
async function detectLock() {
  try { LOCK.avail = !!(window.isSecureContext && window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch (e) { LOCK.avail = false; }
}
const sha256 = async (b) => new Uint8Array(await crypto.subtle.digest('SHA-256', b));
function derToRaw(der) { // signature ECDSA (format DER) → r||s (64 octets) pour WebCrypto
  let i = 2; if (der[1] & 0x80) i += der[1] & 0x7f; const part = () => { i++; const len = der[i++]; let v = der.slice(i, i + len); i += len; while (v.length > 32 && v[0] === 0) v = v.slice(1); const o = new Uint8Array(32); o.set(v, 32 - v.length); return o; };
  const r = part(), s2 = part(); const out = new Uint8Array(64); out.set(r); out.set(s2, 32); return out;
}
async function enableLock(delay) {
  const cred = await navigator.credentials.create({ publicKey: {
    rp: { name: 'Mes heures', id: location.hostname }, user: { id: new TextEncoder().encode(store.user.id), name: store.user.email || 'compte', displayName: 'Mes heures' },
    challenge: crypto.getRandomValues(new Uint8Array(32)), pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' }, timeout: 60000, attestation: 'none' } });
  let pub = null, alg = null; try { pub = cred.response.getPublicKey?.(); alg = cred.response.getPublicKeyAlgorithm?.(); } catch (e) {}
  setLockCfg({ id: b64u.enc(cred.rawId), pub: pub ? b64u.enc(pub) : null, alg: alg ?? null, delay, at: new Date().toISOString() });
  D().verrou = true; save();
}
/** Demande au téléphone de reconnaître la personne. Renvoie true seulement si TOUS les contrôles passent. */
async function verifyLock() {
  const cfg = lockCfg(); if (!cfg) throw new Error('nocred');
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const a = await navigator.credentials.get({ publicKey: { challenge, rpId: location.hostname, allowCredentials: [{ type: 'public-key', id: b64u.dec(cfg.id), transports: ['internal'] }], userVerification: 'required', timeout: 60000 } });
  const ad = new Uint8Array(a.response.authenticatorData); const cdj = new Uint8Array(a.response.clientDataJSON);
  const cd = JSON.parse(new TextDecoder().decode(cdj));
  const rp = await sha256(new TextEncoder().encode(location.hostname));
  if (b64u.enc(a.rawId) !== cfg.id || cd.type !== 'webauthn.get' || cd.challenge !== b64u.enc(challenge) || cd.origin !== location.origin) return false;
  if (!rp.every((x, i) => x === ad[i]) || !(ad[32] & 0x01) || !(ad[32] & 0x04)) return false; // présence ET vérification de la personne
  if (cfg.pub && (cfg.alg === -7 || cfg.alg === -257)) {
    const algo = cfg.alg === -7 ? { name: 'ECDSA', namedCurve: 'P-256' } : { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
    const key = await crypto.subtle.importKey('spki', b64u.dec(cfg.pub), algo, false, ['verify']);
    const data = new Uint8Array(ad.length + 32); data.set(ad); data.set(await sha256(cdj), ad.length);
    const sig = new Uint8Array(a.response.signature);
    const ok = await crypto.subtle.verify(cfg.alg === -7 ? { name: 'ECDSA', hash: 'SHA-256' } : algo, key, cfg.alg === -7 ? derToRaw(sig) : sig, data);
    if (!ok) return false;
  }
  return true;
}
async function logoutNow() { await store.flush(); try { await sb.auth.signOut(); } catch (e) {} store.forget(); S.isAdmin = false; S.authMode = 'login'; S.view = 'compte'; render(); }
function lockNow() { if (!lockWanted() || S.locked) return; if (MODAL.cancel) { MODAL.cancel(); guardOff('modal'); } S.locked = true; LOCK.fails = 0; LOCK.auto = false; S.lockPw = false; paintLock(); }
function unlockNow() { S.locked = false; LOCK.last = Date.now(); LOCK.fails = 0; S.lockPw = false; paintLock(); }
/** L'écran de verrouillage recouvre l'application sans l'effacer : une saisie en cours est retrouvée après déverrouillage. */
function paintLock() {
  let el = document.getElementById('lockscreen');
  if (!S.locked) { if (el) el.remove(); document.body.classList.remove('locked'); return; }
  if (!el) { el = document.createElement('div'); el.id = 'lockscreen'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); document.body.appendChild(el); }
  document.body.classList.add('locked'); el.innerHTML = V.verrou();
  const ios = deviceInfo()[0] === 'ios';
  if (lockCfg() && LOCK.avail && !LOCK.auto && !ios && document.visibilityState === 'visible') { LOCK.auto = true; setTimeout(() => tryUnlock(), 250); }
}
async function tryUnlock() {
  if (LOCK.busy) return; LOCK.busy = true;
  try { if (await verifyLock()) { unlockNow(); return; } LOCK.fails++; }
  catch (e) { if (e?.message === 'nocred') S.lockPw = true; else LOCK.fails++; }
  finally { LOCK.busy = false; }
  if (S.locked) paintLock();
}
V.verrou = () => {
  const cfg = lockCfg(); const bio = cfg && LOCK.avail !== false;
  return `<div class="welcome"><div class="mark">${LOGO}</div><h1>Mes heures</h1><p class="lead">Application verrouillée</p></div>
  <section class="card">
    ${bio ? `<button class="btn big" data-l="unlock">Déverrouiller</button><p class="small">Avec l'empreinte, le visage ou le code de votre téléphone, selon ce qu'il propose.</p>` : `<p class="small">${cfg ? 'Le déverrouillage par le téléphone n\'est pas disponible en ce moment.' : 'Le verrouillage est activé sur votre compte mais pas encore sur ce téléphone.'} Utilisez le mot de passe de votre compte.</p>`}
    ${LOCK.fails >= 3 ? '<p class="warnt">Plusieurs essais n\'ont pas abouti. Le téléphone propose normalement son code de secours ; sinon, utilisez le mot de passe de votre compte.</p>' : LOCK.fails ? '<p class="small">Non reconnu ou annulé. Réessayez.</p>' : ''}
    ${S.lockPw || !bio ? `<form id="f-lockpw"><label>Mot de passe de votre compte<input name="pw" type="password" autocomplete="current-password" required></label><button class="btn ${bio ? 'soft' : 'big'}">Déverrouiller avec le mot de passe</button><p class="small">Connexion Internet nécessaire.</p></form>` : '<button class="btn line" data-l="pw">Utiliser mon mot de passe</button>'}
    <button class="btn line" data-l="logout">Me déconnecter</button></section>`;
};
function lockSection() {
  if (!store.user) return '';
  const cfg = lockCfg(); const d = lockDelay();
  const sel = `<label>Verrouiller<select id="lockdelay">${DELAYS.map(([v, l]) => `<option value="${v}" ${v === d ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`;
  const body = LOCK.avail === null ? '<p class="small">Vérification des possibilités de ce téléphone…</p>'
    : cfg ? `<p><span class="badge ok">Activé sur ce téléphone</span></p>${sel}<div class="two"><button class="btn soft" data-a="locktest">Tester</button><button class="btn line" data-a="lockoff">Désactiver</button></div>`
      : !LOCK.avail ? `<p class="small">Ce téléphone (ou ce navigateur) ne propose pas de déverrouillage par empreinte ou visage aux applications web : la fonction n'est pas disponible ici. Vérifiez qu'une empreinte, un visage ou un code de verrouillage est enregistré dans les réglages du téléphone, puis rouvrez Mes heures.</p>${D()?.verrou ? '<p class="small">Verrouillage activé sur votre compte : sur ce téléphone, il se déverrouille avec votre mot de passe.</p><button class="btn line" data-a="lockoff">Désactiver le verrouillage</button>' : ''}`
        : `${D()?.verrou ? '<p><span class="badge warn">Activé sur votre compte, pas sur ce téléphone</span></p><p class="small">Ici, l\'application se déverrouille pour l\'instant avec votre mot de passe.</p>' : '<p class="small">À l\'ouverture et après un délai sans utilisation, Mes heures demandera la reconnaissance de votre téléphone.</p>'}${sel}<button class="btn soft" data-a="lockon">Activer le déverrouillage biométrique${D()?.verrou ? ' sur ce téléphone' : ''}</button>${D()?.verrou ? '<button class="btn line" data-a="lockoff">Désactiver le verrouillage</button>' : ''}`;
  return `<section class="card"><h3>Sécurité et déverrouillage</h3>${body}
    <p class="small">Méthode : celle que vous avez enregistrée dans les réglages du téléphone (empreinte digitale ou reconnaissance faciale, avec le code du téléphone en secours). Une application web ne peut pas imposer l'une plutôt que l'autre, ni savoir laquelle est installée ; le téléphone peut appeler cela une « clé d'accès ».</p>
    <p class="small">Aucune image du visage, aucune empreinte ni aucun modèle biométrique n'est lu, enregistré ou envoyé par Mes heures : le téléphone répond seulement « reconnu » ou « refusé ». Ce verrou protège l'accès à l'application sur ce téléphone ; il est distinct de la double authentification de l'administration.</p></section>`;
}
document.addEventListener('visibilitychange', () => {
  if (!lockWanted()) return;
  if (document.visibilityState === 'hidden') { LOCK.hiddenAt = Date.now(); if (lockDelay() === 0) lockNow(); }
  else if (LOCK.hiddenAt != null) { const gone = Date.now() - LOCK.hiddenAt; LOCK.hiddenAt = null; if (gone >= lockDelay() * 1000) lockNow(); else LOCK.last = Date.now(); if (S.locked) { LOCK.auto = false; paintLock(); } }
});
['pointerdown', 'keydown'].forEach((t) => document.addEventListener(t, () => { LOCK.last = Date.now(); }, true));
setInterval(() => { if (lockWanted() && !S.locked && document.visibilityState === 'visible' && Date.now() - LOCK.last >= Math.max(lockDelay(), 60) * 1000) lockNow(); }, 10000);
document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('#lockscreen [data-l]'); if (!b) return; ev.preventDefault();
  if (b.dataset.l === 'unlock') tryUnlock();
  if (b.dataset.l === 'pw') { S.lockPw = true; paintLock(); document.querySelector('#f-lockpw input')?.focus(); }
  if (b.dataset.l === 'logout') { if (await ask('Se déconnecter ?', 'Vos données restent dans votre compte ; les saisies pas encore envoyées sont gardées sur ce téléphone.', 'Me déconnecter')) { unlockNow(); await logoutNow(); } }
});
document.addEventListener('submit', async (ev) => {
  if (ev.target.id !== 'f-lockpw') return; ev.preventDefault(); ev.stopImmediatePropagation();
  const pw = ev.target.pw.value; if (!pw || !store.user?.email) return;
  try { const { error } = await sb.auth.signInWithPassword({ email: store.user.email, password: pw }); if (error) throw error; unlockNow(); toast('Déverrouillé.'); }
  catch (e) { toast(authError(e), true); }
}, true);

V.maintenance = () => { const c = CFG.data || {}; return `<div class="welcome"><div class="mark">${LOGO}</div><h1>Mes heures</h1></div>
  <section class="card attn" role="alert"><h3>Maintenance en cours</h3><p>${esc(c.message || '')}</p>
    ${c.eta ? `<p class="small">Rétablissement estimé : ${esc(new Date(c.eta).toLocaleString('fr-FR', { dateStyle: 'full', timeStyle: 'short' }))}</p>` : ''}
    ${store.data?.dirty ? '<p class="small">Vos dernières saisies sont gardées sur ce téléphone et partiront automatiquement à la reprise.</p>' : ''}
    <button class="btn soft" data-a="cfgretry">Réessayer</button></section>`; };
V.suspendu = () => `<div class="welcome"><div class="mark">${LOGO}</div><h1>Mes heures</h1></div>
  <section class="card attn" role="alert"><h3>Compte suspendu</h3><p>Votre compte est momentanément suspendu par l'administrateur de l'application. Vos données sont conservées.</p>
    <p class="small">Pour en savoir plus : ${esc(PRIVACY.contact || 'le responsable de l\'application')}.</p><button class="btn soft" data-a="cfgretry">Réessayer</button></section>`;
V.attente = () => `<div class="welcome"><div class="mark">${LOGO}</div><h1>Mes heures</h1></div>
  <section class="card attn" role="alert"><h3>Synchronisation suspendue</h3><p>Vos données sont conservées dans votre compte et seront disponibles sur ce téléphone dès la reprise de la synchronisation.</p><button class="btn soft" data-a="cfgretry">Réessayer</button></section>`;
V.compte = () => {
  if (S.authMode === 'signup' && !on('inscription')) S.authMode = 'login';
  const signup = S.authMode === 'signup';
  return `<div class="welcome"><div class="mark">${LOGO}</div><h1>Mes heures</h1>
    <p class="lead">Vos heures et votre salaire estimé. Votre compte garde tout votre historique, même si vous changez de téléphone.</p>
    <p class="small" id="appversion">${esc(versionLabel())}</p></div>
  ${on('inscription') ? `<div class="seg3"><button class="${!signup ? 'on' : ''}" data-a="authmode" data-v="login">J'ai un compte</button><button class="${signup ? 'on' : ''}" data-a="authmode" data-v="signup">Créer un compte</button></div>` : '<p class="small center">La création de nouveaux comptes est temporairement indisponible.</p>'}
  ${!signup && !on('connexion') ? '<section class="card attn"><h3>Connexion temporairement indisponible</h3><p>Réessayez un peu plus tard. Vos données sont conservées.</p></section>' : ''}
  <form class="card" id="f-auth">
    <h3>${signup ? 'Créer mon compte' : 'Me connecter'}</h3>
    ${signup ? identityFields(S.su || {}, true) : ''}
    <label>E-mail<input name="email" type="email" autocomplete="email" required value="${esc(S.authEmail || '')}"></label>
    <label>Mot de passe${signup ? '<span class="hint">8 caractères minimum. Notez-le : il servira à retrouver vos données.</span>' : ''}<input name="pw" type="password" minlength="8" autocomplete="${signup ? 'new-password' : 'current-password'}" required></label>
    <button class="btn big" ${S.busy ? 'disabled' : ''}>${S.busy ? 'Patientez…' : signup ? 'Créer mon compte' : 'Me connecter'}</button>
    ${!signup ? '<button type="button" class="btn line" data-a="forgot">Mot de passe oublié ?</button>' : ''}
    <p class="small">Vos heures et vos montants ne sont visibles que par vous.${signup ? ' Nom, prénom, téléphone, n° d\'intérimaire et agence sont obligatoires : ils identifient votre compte auprès du responsable de l\'application (registre des comptes) et figurent sur vos relevés. Ils ne servent à aucune prospection commerciale.' : ''} <a href="#" data-go="confidentialite">Confidentialité</a></p>
  </form>`;
};
/** Champs d'identité. v : valeurs ; all : tous les champs (inscription) ou seulement ceux qui manquent. */
function identityFields(v, all, err = {}) {
  const need = (k) => all || k in err;
  const inp = (k, l, ac, extra = '') => `<label>${l}<input name="${k}" value="${esc(v[k] || '')}" autocomplete="${ac}" required ${extra}>${err[k] && !all ? `<span class="hint bad">${esc(err[k])}</span>` : ''}</label>`;
  const autre = (v.agence || 'accesud') === 'autre';
  return `${need('prenom') ? inp('prenom', 'Prénom', 'given-name', 'maxlength="60"') : ''}${need('nom') ? inp('nom', 'Nom', 'family-name', 'maxlength="60"') : ''}
    ${need('tel') ? inp('tel', 'Téléphone<span class="hint">ex. 06 12 34 56 78</span>', 'tel', 'type="tel" inputmode="tel" maxlength="25"') : ''}
    ${need('matricule') ? inp('matricule', 'N° d\'intérimaire<span class="hint">Il figure sur vos bulletins de paie et contrats de mission.</span>', 'off', 'maxlength="30" autocapitalize="characters"') : ''}
    ${need('agence') ? `<label>Agence d'intérim<select name="agence" required>${AGENCES.map(([k, l]) => `<option value="${k}" ${k === (v.agence || 'accesud') ? 'selected' : ''}>${l}</option>`).join('')}</select></label>` : ''}
    ${need('agence') || need('agenceNom') ? `<label class="agnom" ${autre ? '' : 'hidden'}>Nom de votre agence<input name="agenceNom" value="${esc(v.agenceNom || '')}" maxlength="60" ${autre ? 'required' : ''}>${err.agenceNom && !all ? `<span class="hint bad">${esc(err.agenceNom)}</span>` : ''}</label>` : ''}`;
}
/** Lit les champs d'identité présents dans un formulaire et les fusionne avec les valeurs connues. */
function readIdentity(f, base) {
  const v = { ...base }; for (const k of ['prenom', 'nom', 'tel', 'matricule', 'agence', 'agenceNom']) if (f.elements[k]) v[k] = tidy(f.elements[k].value);
  if (v.agence !== 'autre') v.agenceNom = ''; return v;
}
V.completer = () => {
  const v = identity(); const err = identityErrors(v); const miss = Object.keys(err);
  const known = [['prenom', 'Prénom'], ['nom', 'Nom'], ['tel', 'Téléphone'], ['matricule', 'N° d\'intérimaire']].filter(([k]) => !err[k]).map(([k, l]) => row(l, esc(v[k])));
  if (!err.agence && !err.agenceNom) known.push(row('Agence', esc(v.agence === 'autre' ? v.agenceNom : (AGENCES.find(([k]) => k === v.agence) || [, v.agence])[1])));
  return `<div class="welcome"><div class="mark">${LOGO}</div><h1>Mes heures</h1></div>
  <form class="card" id="f-ident"><h3>Complétez votre profil</h3>
    <p class="small">Nom, prénom, téléphone, n° d'intérimaire et agence sont désormais obligatoires pour utiliser Mes heures. Vos heures et vos réglages sont conservés : rien n'est effacé.</p>
    ${known.length ? `<div>${known.join('')}<p class="small">Déjà renseigné : modifiable ensuite dans Profil.</p></div>` : ''}
    ${miss.length ? identityFields(v, false, Object.fromEntries(miss.map((k) => [k, k === 'agenceNom' ? err[k] : '']))) : ''}
    ${S.idMsg ? `<p class="warnt" role="alert">${esc(S.idMsg)}</p>` : ''}
    <button class="btn big" ${S.busy ? 'disabled' : ''}>${S.busy ? 'Enregistrement…' : miss.length ? 'Enregistrer et continuer' : 'Réessayer'}</button>
    <p class="small">Pourquoi ces informations ? Elles identifient votre compte auprès du responsable de l'application et figurent sur vos relevés. Seul l'administrateur y a accès, jamais les autres utilisateurs. <a href="#" data-go="confidentialite">Confidentialité</a></p>
    <button type="button" class="btn line" data-a="logout">Me déconnecter</button></form>`;
};
/* ---------- Mot de passe oublié (Supabase Auth : lien personnel, à usage unique, limité dans le temps) ---------- */
const PW_MIN = 8;
function pwProblem(pw, pw2) {
  if (pw.length < PW_MIN) return `Mot de passe trop court : ${PW_MIN} caractères minimum.`;
  if (/^(.)\1+$/.test(pw)) return 'Mot de passe trop simple : n\'utilisez pas un seul caractère répété.';
  if (pw2 != null && pw !== pw2) return 'Les deux mots de passe ne sont pas identiques.';
  return '';
}
V.oubli = () => `<div class="welcome"><div class="mark">${LOGO}</div><h1>Mes heures</h1></div>
  <form class="card" id="f-oubli"><h3>Mot de passe oublié</h3>
  ${S.oubliSent ? `<p>Si un compte Mes heures existe pour cette adresse, un e-mail vient de lui être envoyé. Il contient un lien personnel, valable une seule fois et pour une durée limitée.</p>
    <p class="small">Ouvrez ce lien <b>sur ce téléphone</b> : l'application vous demandera votre nouveau mot de passe. Pensez à regarder dans les courriers indésirables. Votre ancien mot de passe n'est pas nécessaire.</p>` : `<p class="small">Indiquez l'adresse e-mail de votre compte. Vous recevrez un lien pour choisir un nouveau mot de passe, sans avoir besoin de l'ancien.</p>`}
  <label>E-mail<input name="email" type="email" autocomplete="email" required value="${esc(S.authEmail || '')}"></label>
  <button class="btn big" ${S.busy || S.oubliWait > Date.now() ? 'disabled' : ''}>${S.oubliSent ? 'Renvoyer le lien' : 'Recevoir le lien'}</button>
  ${S.oubliWait > Date.now() ? '<p class="small">Nouvel envoi possible dans une minute.</p>' : ''}
  <button type="button" class="btn line" data-a="authback">Retour à la connexion</button></form>`;
V.lienko = () => `<div class="welcome"><div class="mark">${LOGO}</div><h1>Mes heures</h1></div>
  <section class="card attn"><h3>Ce lien ne fonctionne plus</h3><p>Il a expiré, il a déjà servi, ou il est incomplet. Pour votre sécurité, un lien de changement de mot de passe ne sert qu'une fois et pour une durée limitée.</p>
  <button class="btn big" data-a="forgot">Demander un nouveau lien</button><button class="btn line" data-a="authback">Retour à la connexion</button></section>`;
V.newpass = () => !store.user ? V.lienko() : `<form class="card" id="f-newpass" style="margin-top:24px"><h3>Nouveau mot de passe</h3>
  <p class="small">Choisissez votre nouveau mot de passe (${PW_MIN} caractères minimum). Il remplacera l'ancien, qui ne fonctionnera plus.</p>
  <label>Nouveau mot de passe<input name="pw" type="password" minlength="${PW_MIN}" autocomplete="new-password" required></label>
  <label>Nouveau mot de passe, encore une fois<input name="pw2" type="password" minlength="${PW_MIN}" autocomplete="new-password" required></label>
  <button type="button" class="btn soft" data-a="pwshow" aria-pressed="false">Afficher les mots de passe</button>
  ${S.npMfa ? '<label>Code de double authentification<span class="hint">Votre compte est protégé par une application d\'authentification : saisissez le code à 6 chiffres qu\'elle affiche.</span><input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label>' : ''}
  <button class="btn big" ${S.busy ? 'disabled' : ''}>${S.busy ? 'Patientez…' : 'Enregistrer'}</button></form>`;
async function checkNpMfa() { // compte protégé par la double authentification : le code reste exigé pour changer le mot de passe
  try { const { data } = await sb.auth.mfa.getAuthenticatorAssuranceLevel(); const need = data?.nextLevel === 'aal2' && data?.currentLevel !== 'aal2'; if (need !== !!S.npMfa) { S.npMfa = need; if (S.view === 'newpass') render(); } } catch (e) {}
}
V.accueil = () => {
  const p = defaultPayParams();
  return `<div class="welcome">
    <div class="mark">${LOGO}</div>
    <h1>Mes heures</h1>
    <p class="lead">Collez votre planning, l'application compte vos heures et estime votre salaire.</p>
    <ol class="steps"><li><span><b>Collez</b> le planning que vous recevez (texte copié du message ou du mail).</span></li><li><span><b>Vérifiez</b> les journées reconnues et corrigez si besoin.</span></li><li><span><b>Consultez</b> vos heures du mois et votre salaire estimé.</span></li></ol>
  </div>
  <form class="card" id="f-start">
    <h3>Pour commencer</h3>
    <label>Votre prénom<input name="name" autocomplete="given-name" required value="${esc(identity(null).prenom)}"></label>
    <label>Votre taux horaire brut<span class="hint">Il figure sur votre contrat de mission ou votre bulletin.</span><div class="unit"><input name="rate" inputmode="decimal" placeholder="ex. 12,31" required><span>€ / h</span></div></label>
    <label>Votre agence d'intérim<span class="hint">L'application applique ses règles de paie. Vous pourrez tout ajuster dans Réglages.</span><select name="agency">${agencyOptions(AGENCIES[identity(null).agence] ? identity(null).agence : 'accesud')}</select></label>
    <button class="btn big">Commencer</button>
    <p class="small">Vos heures et vos montants restent privés : personne d'autre n'y a accès. Tout se modifie ensuite dans Réglages.</p>
    <p class="small">Le salaire affiché sera une estimation indicative, sans valeur contractuelle : seul votre bulletin de paie fait foi.</p>
  </form>`;
};

V.mois = () => {
  const m = month(); const t = m.totals; const prov = reliabilityOf(m.paramsUsed).provisional;
  const head = `<header class="band">
    <div class="mnav"><button class="arrow" data-a="prev" aria-label="Mois précédent">‹</button><span>${esc(monthLabel(S.ym.y, S.ym.m))}</span><button class="arrow" data-a="next" aria-label="Mois suivant">›</button></div>
    <div class="hours"><b>${H(t.paidMin)}</b><span>travaillées · ${t.workedDays} jour${t.workedDays > 1 ? 's' : ''}</span></div>
    ${!on('salaire') ? '<p class="prov">Calcul du salaire temporairement indisponible : vos heures restent à jour.</p>' : ''}<div class="money" ${on('salaire') ? '' : 'hidden'}><div><span>Brut ${prov ? 'provisoire' : 'estimé'}</span><b>${M(m.pay.grossCents)}</b></div><div><span>Net ${prov ? 'provisoire' : 'estimé'}</span><b>${M(m.pay.netBeforeTaxCents)}</b></div>${eyeBtn()}</div>
    ${prov ? '<p class="prov">Règles de paie de votre agence non vérifiées : montants provisoires (voir Mon salaire).</p>' : ''}
  </header>`;
  const actions = `<button class="btn soft" data-a="coller">Coller mon planning (remplit le calendrier)</button>`;
  // Calendrier du mois : semaines du lundi au dimanche, jours des mois voisins grisés
  const first = `${S.ym.y}-${pad(S.ym.m)}-01`;
  const last = `${S.ym.y}-${pad(S.ym.m)}-${pad(daysInMonth(S.ym.y, S.ym.m))}`;
  const gridStart = mondayOf(first), gridEnd = addDays(mondayOf(last), 6);
  const all = computeDays(D().shifts.filter((s) => s.date >= addDays(gridStart, -7) && s.date <= gridEnd), { params: versions() });
  const byDate = {};
  for (const d of all) (byDate[d.date] = byDate[d.date] || []).push(d);
  const hol = holidaySet([S.ym.y - 1, S.ym.y, S.ym.y + 1], current().holidays.enabled, current().holidays.extraDates);
  const now = today();
  let cells = '';
  for (let d = gridStart; d <= gridEnd; d = addDays(d, 1)) {
    const list = byDate[d] || [];
    const mins = list.reduce((x, y) => x + y.paidMin, 0);
    const out = d < first || d > last;
    const wd = weekdayOf(d);
    const cls = ['cell', out && 'out', d === now && 'today', mins && 'work', (wd === 0 || hol.has(dayNumber(d))) && 'red', S.sel?.dates.includes(d) && 'sel', S.sel?.src === d && 'src', S.sel?.srcs?.includes(d) && 'src'].filter(Boolean).join(' ');
    const dots = [list.some((x) => x.nightMin) && '<i class="dot n" title="nuit"></i>', list.some((x) => x.sundayMin || x.holidayMin) && '<i class="dot s" title="dimanche ou férié"></i>', list.some((x) => x.overtimeMin) && '<i class="dot o" title="heures sup"></i>'].filter(Boolean).join('');
    const label = `${dayLong(d)}${mins ? ', ' + H(mins) : ', aucune heure'}${S.sel?.dates.includes(d) ? ', sélectionné' : ''}`;
    cells += `<button class="${cls}" data-a="pickday" data-date="${d}" aria-label="${esc(label)}" ${S.sel ? `aria-pressed="${S.sel.dates.includes(d)}"` : ''}><span class="num">${+d.slice(8, 10)}</span>${mins ? `<b>${H(mins).replace('h00', 'h')}</b>` : '<em>+</em>'}${dots ? `<span class="dots">${dots}</span>` : ''}</button>`;
  }
  const cal = `<section class="cal">
    <div class="dow">${['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'].map((x) => `<span>${x}</span>`).join('')}</div>
    <div class="grid7">${cells}</div>
    <div class="legend"><span><i class="dot n"></i>nuit</span><span><i class="dot s"></i>dimanche / férié</span><span><i class="dot o"></i>heures sup</span></div>
  </section>
  ${S.sel ? selBar() : `<p class="small center">Touchez un jour pour y mettre vos heures. Appui long sur un jour : afficher, copier, supprimer…</p>
  <button class="btn line" data-a="selstart">☑ Sélectionner plusieurs jours (copier, supprimer)</button>`}`;
  const weeks = m.weeks.length ? `<section class="card"><h3>Heures par semaine</h3>${current().overtime.enabled ? '<p class="small">Heures sup au-delà de 35 h : +25 % de la 36e à la 43e heure, +50 % à partir de la 44e.</p>' : (current().premiums.saturdayPct ?? 100) > 100 ? `<p class="small">Comme sur votre bulletin, les heures du samedi sont payées à ${current().premiums.saturdayPct} %.</p>` : ''}${m.weeks.map((w) => {
    const e = addDays(w.weekStart, 6); const [t1 = 0, t2 = 0] = w.overtimeByTranche;
    const det = w.overtimeMin ? `<small class="warnt">dont ${t1 ? `${H(t1)} à +25 %` : ''}${t1 && t2 ? ' et ' : ''}${t2 ? `${H(t2)} à +50 %` : ''}</small>` : '';
    return row(`Du ${+w.weekStart.slice(8, 10)} au ${+e.slice(8, 10)} ${FR_MONTHS[+e.slice(5, 7) - 1]}${det}`, H(w.paidMin));
  }).join('')}</section>` : '';
  const split = m.days.length ? `<section class="card"><h3>Répartition du mois</h3>
    ${row('Heures normales', H(t.normalMin))}${row('Heures de nuit', H(t.nightMin))}${row('Heures du samedi', H(t.saturdayMin || 0))}${row('Heures du dimanche', H(t.sundayMin))}${row('Heures de jours fériés', H(t.holidayMin))}${row('Heures supplémentaires', H(t.overtimeMin))}
    <p class="small">Chaque heure n'est majorée qu'une fois : une heure de nuit un dimanche compte en heure de nuit, comme sur le relevé de l'agence.</p></section>` : '';
  // Résumé : heures du jour, de la semaine et du mois
  const n = today(); const isCur = n.startsWith(`${S.ym.y}-${pad(S.ym.m)}`);
  const allW = groupWeeks(all, versions());
  const wk = allW.find((w) => w.weekStart === mondayOf(n));
  const dayMin = (byDate[n] || []).reduce((x, y) => x + y.paidMin, 0);
  const tiles = isCur
    ? [['Aujourd\'hui', H(dayMin), ''], ['Semaine', H(wk?.paidMin ?? 0), wk?.overtimeMin ? `dont ${H(wk.overtimeMin)} sup.` : 'sur 35 h'], ['Mois', H(t.paidMin), `${t.workedDays} jour${t.workedDays > 1 ? 's' : ''}`]]
    : [['Par jour', t.workedDays ? H(Math.round(t.paidMin / t.workedDays)) : '0h00', 'en moyenne'], ['Par semaine', m.weeks.length ? H(Math.round(t.paidMin / m.weeks.length)) : '0h00', 'en moyenne'], ['Mois', H(t.paidMin), `${t.workedDays} jour${t.workedDays > 1 ? 's' : ''}`]];
  const summary = `<section class="tiles">${tiles.map(([k, v, s]) => `<div><span>${k}</span><b>${v}</b>${s ? `<small>${s}</small>` : ''}</div>`).join('')}</section>`;
  const dl = `<button class="btn line" data-a="releve">⤓ Télécharger mon relevé d'heures</button>`;
  return head + summary + cal + actions + dl + weeks + split;
};
const row = (k, v, cls = '') => `<div class="row ${cls}"><span>${k}</span><b>${v}</b></div>`;

V.salaire = () => {
  const m = month(); const p = m.pay; const prm = m.paramsUsed;
  const explain = {
    BASE: 'Toutes vos heures payées au taux normal.',
    MAJ_NUIT: `Supplément pour les heures entre ${prm.night.start} et ${prm.night.end}.`,
    MAJ_DIM: 'Supplément pour les heures faites le dimanche.',
    MAJ_FERIE: 'Supplément pour les heures faites un jour férié.',
    MAJ_SAM: `Les heures du samedi sont payées à ${fr(prm.premiums.saturdayPct ?? 100)} %.`,
    HS1: 'Heures au-delà de la durée normale de la semaine (lundi → dimanche), 1re tranche.',
    HS2: 'Heures supplémentaires de la 2e tranche, dans la semaine.',
    IFM: 'Prime de fin de mission, calculée sur tout ce qui précède.',
    ICCP: 'Indemnité de congés payés, calculée sur tout ce qui précède.',
  };
  const slip = D().slips[`${S.ym.y}-${S.ym.m}`];
  const cible = p.detail?.lignes ? p.detail.netAPayerCents : p.netAfterTaxCents;
  const ecart = slip != null ? slip - cible : null;
  const rel = reliabilityOf(prm);
  const notSubject = new Set((prm.indemnities || []).filter((i) => !i.subjectToContributions).map((i) => `IND_${i.id}`));
  const lineHtml = (l) => `<div class="ln"><div><b>${esc(l.label.replace(/^IFM.*/, 'Prime de fin de mission (IFM)').replace(/^ICCP.*/, 'Congés payés (ICCP)'))}</b><small>${esc(explain[l.code] || (l.code.startsWith('IND_') ? 'Prime ou indemnité de votre contrat.' : ''))}${l.base ? ` · ${esc(maskText(l.base))}` : ''}</small></div><b>${M(l.amountCents)}</b></div>`;
  return `<div class="mnav plain"><button class="arrow" data-a="prev">‹</button><span>${esc(monthLabel(S.ym.y, S.ym.m))}</span><button class="arrow" data-a="next">›</button></div>
  ${rel.provisional ? `<section class="card attn"><h3>⚠ Montants provisoires</h3><p class="small">Les règles de paie ${esc(deN(rel.ag.name))} ne sont pas encore vérifiées sur un bulletin. Ne vous fiez pas à ces montants pour l'instant. Le nombre d'heures, lui, dépend surtout de vos horaires saisis.</p><button class="btn soft" data-go="reglages">Voir les règles utilisées</button></section>` : ''}
  ${!rel.provisional && rel.custom ? '<p class="small center">Calcul fait avec des réglages que vous avez modifiés.</p>' : ''}
  <p class="small center">Calculé avec : ${esc(rel.ag.name)} (${esc(rel.label.toLowerCase())}) · ${M(prm.hourlyRateCents)} / h${(D().history || []).length ? ` · dernier changement de réglages le ${esc(new Date(D().history.at(-1).at).toLocaleDateString('fr-FR'))} (voir Réglages → Historique)` : ''}</p>
  <section class="card total">${eyeBtn()}<span>Salaire brut ${rel.provisional ? 'provisoire' : 'estimé'}</span><b>${M(p.grossCents)}</b><span>Net estimé, avant impôt</span><b class="green">${M(p.netBeforeTaxCents)}</b>
    <p class="small">Estimation indicative, sans valeur contractuelle : ce n'est pas une promesse de salaire et un écart avec votre paie réelle est possible. Seul votre bulletin de paie fait foi.</p>
    <details><summary class="small">Lire l'avertissement complet</summary><p class="small">${esc(AVERTISSEMENT)}</p></details></section>
  ${D().interim ? (() => { const ifm = Math.round(p.grossCents * prm.interim.ifmPct / 100); const iccp = Math.round((p.grossCents + ifm) * prm.interim.iccpPct / 100);
    return `<section class="card"><h3>À percevoir en fin de mission</h3><p class="small">Ces primes ne figurent pas sur le bulletin du mois : l'agence les verse à la fin de la mission. Montants acquis ce mois-ci (bruts, estimés) :</p>
    <div class="ln"><div><b>Prime de fin de mission (IFM)</b><small>${fr(prm.interim.ifmPct)}&nbsp;% du brut du mois</small></div><b>${M(ifm)}</b></div>
    <div class="ln"><div><b>Congés payés (ICCP)</b><small>${fr(prm.interim.iccpPct)}&nbsp;% du brut + IFM</small></div><b>${M(iccp)}</b></div>
    <div class="ln sum"><b>Total brut à venir</b><b>${M(ifm + iccp)}</b></div></section>`; })() : ''}
  <section class="card"><h3>D'où vient ce montant</h3>
    ${p.lines.filter((l) => !notSubject.has(l.code)).map(lineHtml).join('') || '<p class="small">Aucune heure ce mois-ci.</p>'}
    <div class="ln sum"><b>Total brut</b><b>${M(p.grossCents)}</b></div>
    ${p.detail?.lignes ? detailCotisHtml(p) : `<div class="ln"><div><b>Cotisations sociales</b><small>Retenues sur le brut, estimées à ${fr(prm.net.contributionsPct)}&nbsp;%.</small></div><b>− ${M(p.contributionsCents)}</b></div>`}
    ${p.lines.filter((l) => notSubject.has(l.code)).map(lineHtml).join('')}
    <div class="ln sum"><b>Net estimé</b><b class="green">${M(p.netBeforeTaxCents)}</b></div>
    ${p.withholdingCents ? `<div class="ln"><div><b>Impôt à la source</b><small>${fr(prm.net.withholdingTaxPct)}&nbsp;%</small></div><b>− ${M(p.withholdingCents)}</b></div><div class="ln sum"><b>Net après impôt</b><b>${M(p.netAfterTaxCents)}</b></div>` : ''}
    ${p.detail?.lignes && (p.detail.acompteCents || p.detail.retenuesCents) ? `${p.detail.acompteCents ? `<div class="ln"><div><b>Acompte déjà reçu</b><small>Avance sur salaire : ce n'est pas une cotisation.</small></div><b>− ${M(p.detail.acompteCents)}</b></div>` : ''}${p.detail.retenuesCents ? `<div class="ln"><div><b>Autres retenues</b><small>Saisie, remboursement… : ce n'est pas une cotisation.</small></div><b>− ${M(p.detail.retenuesCents)}</b></div>` : ''}<div class="ln sum"><b>Net à payer estimé</b><b class="green">${M(p.detail.netAPayerCents)}</b></div>` : ''}
  </section>
  ${p.detail?.lignes ? fiabiliteHtml(p) : p.detail?.indisponible ? `<p class="small center">${esc(p.detail.indisponible)}</p>` : ''}
  ${p.detail?.lignes && !S.hide ? `<form class="card" id="f-adj"><h3>Acompte et retenues du mois</h3><p class="small">Facultatif. Pour estimer le net à payer : indiquez l'acompte déjà reçu et les autres retenues de votre bulletin (jamais confondus avec les cotisations).</p>
    <label>Acompte reçu<div class="unit"><input name="acompte" inputmode="decimal" placeholder="0" value="${p.detail.acompteCents ? fr((p.detail.acompteCents / 100).toFixed(2)) : ''}"><span>€</span></div></label>
    <label>Autres retenues<div class="unit"><input name="retenues" inputmode="decimal" placeholder="0" value="${p.detail.retenuesCents ? fr((p.detail.retenuesCents / 100).toFixed(2)) : ''}"><span>€</span></div></label>
    <button class="btn soft">Enregistrer</button></form>` : ''}
  ${S.hide ? '<section class="card"><h3>Comparer avec ce que j\'ai reçu</h3><p class="small">Montants masqués : touchez l\'œil pour comparer avec votre paie.</p></section>' : `<form class="card" id="f-slip"><h3>Comparer avec ce que j'ai reçu</h3>
    <p class="small">Quand vous recevez votre paie, entrez le montant versé : vous verrez tout de suite s'il y a un écart.</p>
    <div class="unit"><input name="paid" inputmode="decimal" placeholder="Montant reçu" value="${slip != null ? fr((slip / 100).toFixed(2)) : ''}"><span>€</span></div>
    <button class="btn soft">Comparer</button>
    ${ecart != null ? `<p class="${Math.abs(ecart) <= Math.max(100, cible * 0.01) ? 'ok' : 'warn'}">${Math.abs(ecart) <= Math.max(100, cible * 0.01) ? `✓ Pas d'écart notable avec l'estimation${p.detail?.lignes ? ' : <b>estimation vérifiée</b> par votre paie de ce mois' : ''}.` : `Écart de ${M(ecart)} avec l'estimation. Vérifiez vos heures et votre bulletin.`}</p>` : ''}
  </form>`}
  <section class="card"><h3>Garder une trace</h3><p class="small">Le relevé reprend chaque journée, les totaux et le détail du salaire, pour comparer avec le relevé de l'agence.</p>
    <div class="two"><button class="btn soft" data-a="pdf">Relevé PDF</button><button class="btn soft" data-a="xlsx">Tableau Excel</button></div></section>`;
};

V.reglages = () => {
  const p = current(); const lock = !S.unlock;
  const t1 = p.overtime.tranches[0] || { upToHours: 43, ratePct: 125 }, t2 = p.overtime.tranches[1] || { ratePct: 150 };
  const pct = (name, label, val, hint) => `<label>${label}${hint ? `<span class="hint">${hint}</span>` : ''}<div class="unit"><input name="${name}" inputmode="decimal" value="${fr(val)}"><span>%</span></div></label>`;
  const rel = reliabilityOf(p); const ag = rel.ag; const u = D().undo; const hist = D().history || [];
  const inds = p.indemnities || [];
  const PER = { paidHour: 'par heure payée', workedDay: 'par jour travaillé', month: 'par mois' };
  return `<section class="card"><h3>Règles de paie : ${esc(ag.name)}</h3><p>${badge(rel)}</p>
    <p class="small">${esc(rel.text)}</p>
    ${groupList(ag)}
    ${refDetails(rel.key)}
    ${ag.sources.length ? `<p class="small">Contrôlées sur : ${esc(ag.sources.join(' et '))}.</p>` : `<p class="small">Justificatifs reçus : aucun pour l'instant.</p>`}
    ${rel.custom ? '<p class="warnt">Vous avez modifié ces réglages vous-même : ils ne suivent plus les règles de l\'agence.</p>' : ''}
    <button class="btn soft" data-a="applyagency">${ag.rules ? `Remettre les règles ${esc(ag.name)} d'origine` : 'Remettre les paramètres provisoires'}</button>
    <p class="small">Pour changer d'agence : onglet Profil.</p></section>
  ${lock ? `<section class="card lockbar"><h3>🔒 Réglages de calcul protégés</h3><p class="small">Ils comptent vos heures et estiment votre salaire, et sont déjà réglés pour votre agence. Une mauvaise valeur fausserait tous vos résultats : ne les changez que si votre bulletin de paie montre une autre règle.</p><button class="btn soft" data-a="unlock">Modifier ces réglages</button></section>`
    : `<section class="card lockbar open"><h3>Modification en cours</h3><p class="small">Changez seulement ce que votre bulletin montre. Rien n'est pris en compte avant « Enregistrer », et un récapitulatif vous sera montré pour confirmer.</p><button class="btn line" data-a="relock">Annuler sans enregistrer</button></section>`}
  <form id="f-set"><fieldset class="lockset" ${lock ? 'disabled' : ''}>
  <section class="card"><h3>Majorations</h3><p class="small">Pourcentage du taux horaire. 200&nbsp;% = l'heure est payée double. Une heure n'est majorée qu'une fois (la nuit l'emporte sur le dimanche), comme sur le relevé de l'agence.</p>
    ${pct('sunday', 'Dimanche', p.premiums.sundayPct)}${pct('holiday', 'Jour férié', p.premiums.holidayPct)}${pct('night', 'Nuit', p.premiums.nightPct)}<label>Si une heure a plusieurs majorations (ex. nuit + dimanche)<select name="stacking">
      <option value="max" ${p.premiums.stacking === 'max' || p.premiums.stacking === 'priority' ? 'selected' : ''}>Une seule majoration (la nuit l'emporte)</option>
      <option value="nightCumulative" ${p.premiums.stacking === 'nightCumulative' ? 'selected' : ''}>La nuit s'ajoute au dimanche / férié</option>
      <option value="additive" ${p.premiums.stacking === 'additive' ? 'selected' : ''}>Toutes les majorations s'additionnent</option></select></label>
    ${pct('saturday', 'Samedi', p.premiums.saturdayPct ?? 100, '150 % = payé une fois et demie (100 = pas de majoration).')}
    <div class="two"><label>Nuit à partir de<input type="time" name="nstart" value="${p.night.start}"></label><label>jusqu'à<input type="time" name="nend" value="${p.night.end}"></label></div></section>
  <section class="card"><h3>Comptage des heures</h3>
    <label class="check"><input type="checkbox" name="paidb" ${p.breaksPaid ? 'checked' : ''}> Pauses payées<span class="hint">Cochée : la pause n'est pas retirée des heures.</span></label>
    <label class="check"><input type="checkbox" name="round" ${p.startRoundUpToHour ? 'checked' : ''}> Début compté à l'heure pleine<span class="hint">Un poste prévu à 7h45 est compté à partir de 8h00.</span></label></section>
  <section class="card"><h3>Heures supplémentaires</h3>
    <label class="check"><input type="checkbox" name="ot" ${p.overtime.enabled ? 'checked' : ''}> Compter les heures supplémentaires</label>
    <label>Heures normales par semaine<span class="hint">Au-delà, les heures sont supplémentaires (35 h en général).</span><div class="unit"><input name="thr" inputmode="decimal" value="${fr(p.overtime.weeklyThresholdHours)}"><span>h/sem.</span></div></label>
    ${pct('t1', `Majoration jusqu'à ${t1.upToHours ?? 43} h`, t1.ratePct, '125 % = majorées de 25 %.')}${pct('t2', `Majoration au-delà de ${t1.upToHours ?? 43} h`, t2.ratePct, '150 % = majorées de 50 %.')}</section>
  <section class="card"><h3>Intérim</h3>
    <label class="check"><input type="checkbox" name="interim" ${D().interim ? 'checked' : ''}> Afficher l'IFM et les congés payés à percevoir en fin de mission<span class="hint">Ils ne sont pas comptés dans le salaire du mois, comme sur le bulletin.</span></label>
    ${pct('ifmPct', 'Taux IFM (fin de mission)', p.interim.ifmPct)}${pct('iccpPct', 'Taux congés payés (ICCP)', p.interim.iccpPct)}</section>
  <section class="card"><h3>Du brut au net</h3>${pct('contrib', 'Cotisations sociales', p.net.contributionsPct, 'Retenues sur le brut, d\'après votre bulletin.')}
    ${pct('pas', 'Impôt à la source', p.net.withholdingTaxPct, 'Taux indiqué sur votre bulletin (0 si vous ne savez pas).')}</section>
  </fieldset>
  ${lock ? '' : '<p class="small">Les changements s\'appliquent à partir du mois en cours : les mois précédents gardent leurs anciens calculs.</p><button class="btn big">Enregistrer</button><button type="button" class="btn line" data-a="relock">Annuler sans enregistrer</button>'}</form>
  <section class="card">${inds.length ? eyeBtn() : ''}<h3>Primes et indemnités</h3>
    <p class="small">Primes prévues par votre contrat de mission (panier, transport, salissure…). N'ajoutez que celles qui figurent sur votre bulletin.</p>
    ${inds.length ? inds.map((i) => `<div class="ln"><div><b>${esc(i.label)}</b><small>${M(i.amountCents)} ${PER[i.per]} · ${i.subjectToContributions ? 'soumise à cotisations' : 'non soumise à cotisations'}${i.inIndemnityBase ? ' · comptée dans IFM et congés payés' : ''}</small></div>${lock ? '' : `<button class="x" data-a="rmind" data-id="${esc(i.id)}" aria-label="Retirer ${esc(i.label)}">✕</button>`}</div>`).join('') : '<p class="small">Aucune prime enregistrée.</p>'}
    ${lock ? '<p class="small">Pour en ajouter ou en retirer : « Modifier ces réglages » plus haut.</p>' : `<form id="f-ind" class="card" style="padding:0;border:0">
      <label>Nom de la prime<input name="label" maxlength="40" placeholder="ex. Prime de panier" required></label>
      <div class="two"><label>Montant<div class="unit"><input name="amount" inputmode="decimal" placeholder="0,00" required><span>€</span></div></label>
      <label>Versée<select name="per"><option value="workedDay">par jour travaillé</option><option value="paidHour">par heure payée</option><option value="month">par mois</option></select></label></div>
      <label class="check"><input type="checkbox" name="subject" checked> Soumise à cotisations<span class="hint">Décochez pour une indemnité non soumise (ex. certains remboursements de frais) : elle s'ajoute au net.</span></label>
      <label class="check"><input type="checkbox" name="inbase"> Comptée dans l'IFM et les congés payés</label>
      <button class="btn soft">Ajouter cette prime</button></form>`}</section>
  <section class="card">${hist.length ? eyeBtn() : ''}<h3>Historique des modifications</h3>${hist.length ? `<details><summary class="small">Voir les ${Math.min(30, hist.length)} dernières modifications</summary>${hist.slice(-30).reverse().map((e) => `<div class="ln"><div><b>${esc(e.what)}</b><small>${esc(new Date(e.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }))}${e.changes?.length ? ' · ' + esc(maskText(e.changes.join(' · '))) : ''}</small></div></div>`).join('')}</details>` : '<p class="small">Aucune modification pour l\'instant.</p>'}
    <p class="small">Chaque changement vaut à partir de sa date : les mois précédents gardent leurs calculs.</p></section>
  ${u ? `<section class="card"><h3>Annuler ma dernière modification</h3><p class="small">${esc(u.what)} le ${esc(new Date(u.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }))}. Vous pouvez revenir aux réglages d'avant.</p><button class="btn soft" data-a="undo">Revenir comme avant</button></section>` : ''}
  <section class="card">${eyeBtn()}<h3>Masquer mes montants</h3><p class="small">L'œil ${EYE_OFF.replace('<svg', '<svg class="inl"')} à côté du salaire masque tous les montants (salaire, primes, taux, historique) ; vos heures restent visibles. Les calculs et les exports ne changent pas.</p>
    <label>À l'ouverture de l'application<select id="privpref"><option value="masque" ${PRIV.pref === 'masque' ? 'selected' : ''}>Toujours masquer les montants (recommandé)</option><option value="dernier" ${PRIV.pref === 'dernier' ? 'selected' : ''}>Garder mon dernier choix</option></select></label></section>
  <button class="btn line" data-go="confidentialite">Confidentialité et données personnelles</button>
  ${on('partage') ? `<section class="card"><h3>Partager MES HEURES</h3><p class="small">Envoyez l'application à un collègue par SMS, WhatsApp, e-mail… Il l'installe et démarre avec son propre compte et un calendrier vide. Tout le monde partage le même lien.</p>
    <p><b>${esc(SHARE_URL)}</b></p><button class="btn soft" data-a="share">Partager MES HEURES</button></section>` : ''}
  ${lockSection()}
  ${S.isAdmin ? `<section class="card adm"><h3>Administration</h3><p class="small">Réservé à votre compte administrateur : le serveur vérifie vos droits à chaque action. Le centre s'ouvre avec votre connexion actuelle (la double authentification reste demandée si elle est activée). Il reste aussi accessible à son adresse indépendante, même pendant une maintenance.</p>
    <a class="btn soft" href="admin/?depuis=app" data-adm="1">Ouvrir l'administration</a></section>` : ''}`;
};

/* ====================== Mon profil ====================== */
const PROFILE = [['name', 'Prénom', 'given-name', ''], ['nom', 'Nom', 'family-name', ''], ['metier', 'Métier', 'organization-title', 'ex. élingueur'], ['tel', 'Téléphone', 'tel', ''], ['matricule', 'N° d\'intérimaire', 'off', 'il figure sur vos bulletins']];
const profVal = (k) => (k === 'name' ? D().name : (D().profile || {})[k]) || '';
V.profil = () => {
  const p = current(); const rel = reliabilityOf(p);
  const info = S.profEdit
    ? `<form class="card" id="f-profil"><h3>Mes informations</h3><p class="small">Prénom, nom, téléphone et n° d'intérimaire sont obligatoires ; le métier est facultatif. Ils sont aussi visibles par l'administrateur de l'application (registre des comptes), avec votre agence.</p>
      ${PROFILE.map(([k, l, ac, ph]) => k === 'metier' ? `<label>${l} <span class="opt">(facultatif)</span><div class="fx"><input name="${k}" value="${esc(profVal(k))}" autocomplete="${ac}" placeholder="${esc(ph)}"><button type="button" class="x" data-a="clearf" aria-label="Retirer : ${l}">✕</button></div></label>`
        : `<label>${l}<input name="${k}" value="${esc(profVal(k))}" autocomplete="${ac}" placeholder="${esc(ph)}" required ${k === 'tel' ? 'type="tel" inputmode="tel"' : ''}></label>`).join('')}
      ${D().agency === 'autre' ? `<label>Nom de votre agence<input name="agenceNom" value="${esc(identity().agenceNom)}" maxlength="60" required></label>` : ''}
      <button class="btn big">Enregistrer</button><button type="button" class="btn line" data-a="profcancel">Annuler</button></form>`
    : `<section class="card"><h3>Mes informations</h3>${PROFILE.map(([k, l]) => row(l, profVal(k) ? esc(profVal(k)) : '<span class="opt">non renseigné</span>')).join('')}${D().agency === 'autre' ? row('Nom de l\'agence', esc(identity().agenceNom) || '<span class="opt">non renseigné</span>') : ''}
      ${D().identitePending ? '<p class="small warnt">Dernière modification pas encore reçue par le serveur : nouvel essai automatique.</p>' : ''}
      <p class="small">Votre nom et votre n° d'intérimaire apparaissent sur les relevés d'heures téléchargés.</p><button class="btn soft" data-a="profedit">Ajouter ou modifier</button></section>`;
  const acc = !store.user ? '<p class="small">Compte indisponible pour le moment (connexion ?).</p>'
    : S.acc === 'email' ? `<form id="f-email" class="card" style="padding:0;border:0"><label>Nouvel e-mail<input name="email" type="email" autocomplete="email" required></label><label>Mot de passe actuel<span class="hint">Pour vérifier que c'est bien vous.</span><input name="pw" type="password" autocomplete="current-password" required></label><button class="btn">Changer mon e-mail</button><button type="button" class="btn line" data-a="acc" data-v="">Annuler</button></form>`
      : S.acc === 'pw' ? `<form id="f-pw" class="card" style="padding:0;border:0"><label>Mot de passe actuel<input name="pw" type="password" autocomplete="current-password" required></label><label>Nouveau mot de passe<span class="hint">8 caractères minimum.</span><input name="npw" type="password" minlength="8" autocomplete="new-password" required></label><label>Nouveau mot de passe, encore une fois<input name="npw2" type="password" minlength="8" autocomplete="new-password" required></label><button class="btn">Changer mon mot de passe</button><button type="button" class="btn line" data-a="acc" data-v="">Annuler</button></form>`
        : '<div class="two"><button class="btn soft" data-a="acc" data-v="email">Changer d\'e-mail</button><button class="btn soft" data-a="pwmail">Changer de mot de passe</button></div><p class="small">Mot de passe oublié ou à changer : un lien de confirmation est envoyé à votre e-mail, l\'ancien mot de passe n\'est pas demandé.</p>';
  return `${info}
  <section class="card"><h3>Mon agence</h3>
    <label>Agence d'intérim<select id="agency-sel">${agencyOptions(D().agency || 'autre')}</select></label>
    <p>${badge(rel)}</p><p class="small">En changeant d'agence, vos heures sont conservées et vos estimations sont recalculées avec les règles de la nouvelle agence.</p>
    <button class="btn soft" data-a="changeagency">Changer d'agence</button></section>
  <form class="card" id="f-rate">${eyeBtn()}<h3>Mon taux horaire</h3><p class="small">Il figure sur votre contrat de mission ou votre bulletin. Nouvelle mission avec un autre taux ? Indiquez la date de début.</p>
    ${S.hide ? `${row('Taux horaire brut', M(p.hourlyRateCents))}<p class="small">Montants masqués : touchez l'œil pour voir et changer votre taux.</p>` : `<label>Taux horaire brut<div class="unit"><input name="rate" inputmode="decimal" value="${fr((p.hourlyRateCents / 100).toFixed(2))}"><span>€ / h</span></div></label>`}
    <fieldset class="scope" ${S.hide ? 'hidden' : ''}><legend>Appliquer à</legend>
      <label class="check"><input type="radio" name="rscope" value="all" checked> Tous mes mois<span class="hint">Pour corriger un taux mal saisi : tout est recalculé.</span></label>
      <label class="check"><input type="radio" name="rscope" value="from"> À partir du :<span class="hint">Nouvelle mission avec un autre taux : les jours d'avant gardent l'ancien.</span></label>
      <input type="date" name="from" value="${monthStart()}" aria-label="Date de début du nouveau taux"></fieldset>
    ${S.hide ? '' : '<button class="btn soft">Changer mon taux</button>'}</form>
  <section class="card"><h3>Mon compte</h3>${row('E-mail', esc(store.user?.email || '—'))}<p class="small" id="syncstate"></p><p class="small" id="srvstate"></p>
    <button class="btn line" data-a="srvtest">Tester la connexion au serveur</button>
    <p class="small">Après une réinstallation ou sur un autre téléphone, connectez-vous avec le même e-mail : tout votre historique revient.</p>
    ${acc}<button class="btn line" data-a="logout">Me déconnecter</button></section>
  ${versionsCard()}
  <section class="card"><h3>Copie de secours</h3>
    <p class="small">En plus du compte, vous pouvez garder une copie dans un fichier.</p>
    <div class="two"><button class="btn soft" data-a="backup">Sauvegarder</button><label class="btn soft filebtn">Restaurer<input type="file" id="restore" accept=".json,application/json" hidden></label></div>
    ${D().lastBackup ? `<p class="small">Dernière sauvegarde : ${esc(new Date(D().lastBackup).toLocaleDateString('fr-FR'))}</p>` : ''}</section>
  <section class="card"><h3>Supprimer</h3><p class="small">Actions définitives. Faites d'abord une copie de secours si vous voulez garder vos heures.</p>
    <button class="btn line danger" data-a="wipe">Effacer toutes mes journées et réglages</button>
    <button class="btn line danger" data-a="delaccount">Supprimer mon compte</button></section>`;
};

/* ====================== Confidentialité ====================== */
// Informations que seul le responsable de l'application peut fournir : tant qu'elles sont vides,
// la page l'indique clairement au lieu d'inventer une identité ou une adresse.
const PRIVACY = {
  responsable: 'Will\'nvest', // nom (ou nom de l'association / entreprise) du responsable du traitement
  get contact() { return CFG.data?.contact || ''; }, // adresse saisie par le responsable dans le centre d'administration (stockée dans Supabase) e-mail de contact pour les questions et les demandes sur les données
  regionServeur: 'Londres, Royaume-Uni (eu-west-2)', // région de stockage choisie dans Supabase (Project Settings → General), ex. « Europe (Paris) »
  baseLegale: 'exécution du service demandé par l\'utilisateur, qui crée son compte volontairement pour suivre ses propres heures', // décision du responsable, ex. « exécution du service demandé par l'utilisateur »
  dureeInactifs: 'supprimés après 2 ans sans aucune connexion, après un e-mail d\'avertissement', // durée de conservation des comptes inactifs, si le responsable en fixe une (sinon : jusqu'à suppression)
  majLe: '8 décembre 2026 (version 22)',
  dureeStats: '',         // durée de conservation de l'historique d'activité (jours d'utilisation) : décision du responsable
  baseStats: '',          // base légale des statistiques et du parrainage : décision du responsable (ex. intérêt légitime)
  baseIdentite: '',       // base légale des 5 informations obligatoires (nom, prénom, téléphone, n° d'intérimaire, agence) : décision du responsable
};
/** Mise en garde sur l'estimation du salaire (affichée dans Mon salaire, la page Confidentialité et les exports). */
const AVERTISSEMENT = 'Les montants affichés sont une estimation indicative, calculée automatiquement à partir des horaires et des paramètres saisis par l\'utilisateur. Ils ne constituent ni une promesse de rémunération, ni un engagement de l\'éditeur de l\'application, de l\'agence d\'intérim ou de l\'employeur, et n\'ont aucune valeur contractuelle. Des écarts avec la paie réellement versée peuvent exister, notamment en raison des règles propres à l\'agence ou à l\'entreprise, des conventions collectives, des primes, absences, cotisations, régularisations et arrondis, ou d\'erreurs de saisie. Seuls le bulletin de paie et le contrat de mission font foi. En cas de doute, adressez-vous à votre agence. L\'éditeur ne peut être tenu responsable des décisions prises sur la seule base de ces estimations.';
V.confidentialite = () => {
  const todo = (v, what) => (v ? esc(v) : `<span class="warnt">[à compléter : ${what}]</span>`);
  const sec = (t, body) => `<section class="card"><h3>${t}</h3>${body}</section>`;
  return `<section class="card"><h3>Confidentialité</h3><p class="small">Ce que « Mes heures » enregistre sur vous, pourquoi, où, et comment tout supprimer. Mise à jour : ${esc(PRIVACY.majLe)}.</p></section>
  ${sec('Qui est responsable ?', `<p>Responsable du traitement : ${todo(PRIVACY.responsable, 'nom du responsable')}.</p><p>Contact pour toute question ou demande : ${todo(PRIVACY.contact, 'adresse e-mail de contact')}.</p><p class="small">« Mes heures » est un outil personnel créé entre collègues. Il n'est lié à aucune agence d'intérim ni à aucun employeur.</p>`)}
  ${sec('Ce qui est enregistré', `<ul class="plain">
    <li><b>Votre adresse e-mail et votre mot de passe</b> : pour votre compte. Le mot de passe est chiffré par le service de connexion : personne ne peut le lire, pas même le responsable.</li>
    <li><b>Vos horaires</b> : dates, heures de début et de fin, pauses, notes que vous écrivez.</li>
    <li><b>Vos réglages de paie</b> : agence, taux horaire, majorations, primes, taux de cotisations et d'impôt que vous saisissez, montants reçus que vous indiquez pour comparer, et l'historique de vos modifications.</li>
    <li><b>Votre identité, obligatoire</b> : nom, prénom, numéro de téléphone, numéro d'intérimaire et agence d'intérim (avec son nom si vous choisissez « Autre agence »). Ces cinq informations sont demandées à l'inscription, ou à la prochaine ouverture pour les comptes créés avant. Le métier reste facultatif.</li>
    <li><b>Le registre des comptes</b> : e-mail, nom, prénom, téléphone, n° d'intérimaire, agence, date à laquelle le profil a été complété, date d'inscription, statut du compte (actif ou suspendu), dates de première et dernière utilisation, de dernière connexion et de dernier enregistrement, agence choisie, version de l'application, type d'appareil (Android, iPhone ou navigateur) et version du système.</li>
    <li><b>L'activité</b> : pour chaque jour d'utilisation, le nombre d'ouvertures de l'application et d'enregistrements. Jamais le contenu de vos heures ni vos montants.</li>
    <li><b>Le partage</b> : le nombre de fois où le bouton « Partager MES HEURES » est utilisé. Le lien de partage est le même pour tout le monde : il ne permet pas de savoir qui a invité qui. Les anciennes données de parrainage (liens personnels utilisés avant le 8 décembre 2026) sont conservées mais ne sont plus alimentées.</li></ul>
    <p><b>Verrouillage par le téléphone (facultatif)</b> : si vous l'activez, le compte garde seulement l'information « verrouillage activé ». Le téléphone garde un identifiant de clé et une clé publique pour vérifier sa réponse. <b>Aucune image du visage, aucune empreinte, aucun modèle biométrique</b> n'est lu, enregistré ou transmis par Mes heures : la reconnaissance est faite uniquement par le système du téléphone (Android ou Apple), qui répond « reconnu » ou « refusé ».</p>
    <p class="small">Rien d'autre : pas de localisation, pas de contacts, pas de publicité, pas de traceur publicitaire. Les partages privés (bouche-à-oreille, lien général copié) ne sont pas détectés.</p>`)}
  ${sec('Pourquoi', `<p>Votre e-mail sert uniquement à vous connecter et à retrouver votre historique après une réinstallation ou un changement de téléphone, et à recevoir le lien « mot de passe oublié ».</p>
    <p>Vos horaires servent à compter vos heures (jour, semaine, mois, nuit, dimanche, fériés) et à produire vos relevés d'heures.</p>
    <p>Vos données de paie servent uniquement à <b>estimer</b> votre salaire, sur votre téléphone. Elles ne sont transmises à aucune agence ni à aucun employeur, et ne sont pas utilisées pour autre chose. Seul votre bulletin de paie fait foi.</p>
    <p>Les cinq informations d'identité sont <b>obligatoires</b> parce qu'elles servent à savoir qui utilise le service (registre des comptes tenu par le responsable), à vous identifier sans confusion entre collègues d'une même agence, à vous joindre en cas de problème sur votre compte, et à figurer sur vos relevés d'heures téléchargés (nom et n° d'intérimaire). Votre numéro de téléphone n'est jamais utilisé pour de la prospection ou de la publicité, ni transmis à une agence, un employeur ou quiconque. Base légale de ces informations : ${todo(PRIVACY.baseIdentite, 'base légale à confirmer par le responsable')}.</p>
    <p>Le registre des comptes sert à gérer le service : savoir qui est inscrit, suspendre un compte en cas d'abus, répondre à vos demandes. L'activité et le parrainage servent à mesurer, sous forme de chiffres d'ensemble, combien de personnes utilisent et partagent l'application. Vos coordonnées ne sont jamais utilisées à des fins commerciales ni transmises à quiconque.</p>
    <p class="small">Base légale : vous utilisez l'application volontairement, pour votre propre usage ; elle ne peut pas fonctionner sans ces données. Base légale retenue : ${todo(PRIVACY.baseLegale, 'base légale à confirmer par le responsable')}. Statistiques et parrainage : ${todo(PRIVACY.baseStats, 'base légale à décider par le responsable')}.</p>`)}
  ${sec('Estimation du salaire : avertissement', `<p>${esc(AVERTISSEMENT)}</p>`)}
  ${sec('Où sont les données', `<p><b>Sur votre téléphone</b>, pour que l'application marche même sans réseau. Le téléphone garde aussi jusqu'à 10 versions précédentes de vos données, copiées avant chaque remplacement (par exemple si vous avez modifié vos heures sur deux appareils) ; elles ne quittent pas le téléphone, restent après une simple déconnexion (comme les saisies pas encore envoyées) et sont effacées quand vous effacez vos données ou supprimez votre compte.</p>
    <p><b>Dans votre compte en ligne</b>, chez Supabase (hébergeur de bases de données), région : ${todo(PRIVACY.regionServeur, 'région du serveur Supabase')}.</p>
    <p>L'application elle-même est publiée par GitHub Pages. Les bibliothèques de programmes (connexion, PDF, Excel) et la police d'écriture sont fournies par l'application elle-même : aucun autre service n'est contacté au chargement.</p>
    <p class="small">Prestataires utilisés : Supabase (comptes et données), GitHub (publication de l'application).</p>`)}
  ${sec('Qui peut voir vos informations', `<p><b>Vos heures et vos montants : vous seul</b>, une fois connecté. Le serveur vérifie à chaque demande que la ligne de données appartient bien au compte connecté : un collègue ne peut ni lire ni modifier vos données, même avec l'application.</p>
    <p><b>Le registre, l'activité et le parrainage</b> sont visibles par le responsable de l'application dans un espace d'administration protégé (compte administrateur vérifié par le serveur, double authentification possible). Il y voit aussi le nombre de journées enregistrées, jamais leur contenu.</p>
    <p>Le responsable, en tant qu'administrateur du serveur, a techniquement accès à la base. Il s'engage à ne pas consulter vos heures, sauf à votre demande, par exemple pour vous aider à récupérer vos données. Chaque action d'administration est inscrite dans un journal.</p>`)}
  ${sec('Comment elles sont protégées', `<ul class="plain"><li>Connexion chiffrée (HTTPS) entre votre téléphone et le serveur.</li><li>Mot de passe de 8 caractères minimum, jamais stocké en clair.</li><li>Votre mot de passe actuel est demandé pour changer d'e-mail ; un nouveau mot de passe se choisit par un lien envoyé à votre e-mail.</li><li>Verrouillage facultatif de l'application par l'empreinte, le visage ou le code du téléphone (Réglages → Sécurité et déverrouillage).</li><li>Chaque compte n'accède qu'à ses propres données (règles de sécurité du serveur).</li></ul>`)}
  ${sec('Combien de temps', `<p>Vos données, y compris vos informations d'identité, sont gardées <b>tant que votre compte existe</b>. Si vous supprimez votre compte, votre compte et vos données sont effacés de la base en ligne au moment de la suppression, puis de ce téléphone.</p>
    <p>Historique d'activité (jours d'utilisation) : ${todo(PRIVACY.dureeStats, 'durée de conservation à décider par le responsable')}. Les comptes supprimés ne laissent qu'un compteur anonyme par mois.</p>
    <p class="small">Limites : l'hébergeur peut garder quelques jours des journaux techniques (par exemple l'adresse e-mail dans les journaux de connexion), selon sa propre politique. Une copie de secours que vous avez téléchargée, ou les données d'un autre téléphone resté hors connexion, ne peuvent pas être effacées à distance.</p>
    <p class="small">Le plan gratuit de l'hébergeur ne propose pas de sauvegardes téléchargeables par le responsable ; s'il existe des copies techniques chez l'hébergeur, elles relèvent de sa propre politique. Les « copies de secours » que vous téléchargez restent sur votre téléphone : vous seul pouvez les supprimer. Comptes inactifs : ${todo(PRIVACY.dureeInactifs, 'durée de conservation à décider par le responsable')}.</p>`)}
  ${sec('Vos droits', `<p>Vous pouvez à tout moment :</p><ul class="plain">
    <li><b>Consulter et corriger</b> vos informations : onglets Profil et Réglages. Une correction de votre nom, prénom, téléphone, n° d'intérimaire ou agence met aussi à jour le registre des comptes.</li>
    <li><b>Récupérer</b> toutes vos données dans un fichier : Profil → Copie de secours → Sauvegarder.</li>
    <li><b>Tout effacer</b> en gardant votre compte : Profil → Supprimer → Effacer toutes mes journées et réglages.</li>
    <li><b>Supprimer votre compte</b> : Profil → Supprimer → Supprimer mon compte. Écrivez SUPPRIMER pour confirmer. C'est immédiat et définitif.</li>
    <li><b>Demander</b> la suppression ou une copie de vos données si vous n'avez plus accès à l'application : écrivez à ${todo(PRIVACY.contact, 'adresse e-mail de contact')}.</li></ul>
    <p class="small">Si vous estimez que vos droits ne sont pas respectés, vous pouvez saisir la CNIL (cnil.fr).</p>`)}
  <button class="btn line" data-go="reglages">Retour aux réglages</button>`;
};

V.coller = () => {
  if (S.draft) return verifView();
  const end = addDays(S.week, 6);
  return `<section class="card"><h3>1. Collez votre planning</h3>
    <p class="small">Copiez le texte reçu (SMS, WhatsApp, e-mail) et collez-le ici, tel quel.</p>
    <textarea id="plan" rows="8" placeholder="Exemple :&#10;Lundi : 7h45 - 19h00&#10;Mardi : repos&#10;Mercredi : 19h00 - 7h00">${esc(S.planText || '')}</textarea>
    <p class="small">Planning reçu en photo ? Ouvrez-la avec Google Lens, touchez « Texte », copiez, puis collez ici.</p></section>
  <section class="card"><h3>2. De quelle semaine s'agit-il ?</h3>
    <p class="small">Utile seulement si votre planning n'indique pas les dates.</p>
    <div class="mnav plain"><button class="arrow" data-a="wprev">‹</button><span>du ${+S.week.slice(8, 10)} au ${+end.slice(8, 10)} ${FR_MONTHS[+end.slice(5, 7) - 1]}</span><button class="arrow" data-a="wnext">›</button></div></section>
  <button class="btn big" data-a="analyse">Lire le planning</button><button class="btn line" data-a="home">Annuler</button>`;
};

function problems(i) {
  if (i.rest) return [];
  const p = [];
  if (!isValidISODate(i.date || '')) p.push('Indiquez la date');
  if (!isValidHHMM(i.start)) p.push('Indiquez l\'heure de début');
  if (!isValidHHMM(i.end)) p.push('Indiquez l\'heure de fin');
  if (!current().breaksPaid && pauseMin(i.breaks) && !whenOf(i.breaks)) p.push('Indiquez si la pause est prise avant ou après 22h');
  return p;
}
function verifView() {
  const items = S.draft.filter((i) => !i.removed);
  const work = items.filter((i) => !i.rest);
  const todo = work.filter((i) => problems(i).length || (i.issues.length && !i.ok));
  const prev = computeDays(work.filter((i) => !problems(i).length).map((i) => ({ id: i.key, userId: 'me', date: i.date, start: i.start, end: i.end, breaks: i.breaks })), { params: versions() });
  const total = prev.reduce((a, d) => a + d.paidMin, 0);
  return `<section class="card"><h3>Vérifiez les journées reconnues</h3>
    <p class="small">${todo.length ? `<b class="warnt">${todo.length} journée${todo.length > 1 ? 's' : ''} à compléter</b> : les cases en orange.` : `Tout est reconnu : ${work.length} journée${work.length > 1 ? 's' : ''}, ${H(total)} au total.`} Les jours de repos ne sont pas enregistrés.</p></section>
  ${items.map((i) => {
    const pb = problems(i); const p = prev.find((d) => d.shiftId === i.key);
    const exists = !i.rest && i.date && D().shifts.some((s) => s.date === i.date);
    if (i.rest) return `<div class="vrow rest" data-k="${i.key}"><span>${i.date ? dayLong(i.date) : esc(i.raw)}</span><span>repos</span><button class="x" data-a="rm" aria-label="Retirer">✕</button></div>`;
    const attn = pb.length || (i.issues.length && !i.ok);
    return `<section class="card v ${attn ? 'attn' : ''}" data-k="${i.key}">
      <div class="vtop"><b>${i.date && isValidISODate(i.date) ? dayLong(i.date) : 'Date ?'}</b>${p ? `<span>${H(p.paidMin)}${p.endsNextDay ? ' · finit le lendemain' : ''}</span>` : ''}<button class="x" data-a="rm" aria-label="Retirer cette journée">✕</button></div>
      <label>Date<input type="date" data-f="date" value="${esc(i.date || '')}"></label><div class="two"><label>Début<input type="time" data-f="start" value="${esc(i.start || '')}"></label><label>Fin<input type="time" data-f="end" value="${esc(i.end || '')}"></label></div>
      <label>${current().breaksPaid ? 'Pause <span class="opt">(payée, non déduite)</span>' : 'Pause non payée'}<div class="unit"><input data-f="pause" inputmode="decimal" value="${hoursText(pauseMin(i.breaks))}" placeholder="0"><span>heure(s)</span></div></label>
      ${pauseMin(i.breaks) && !current().breaksPaid ? whenField(`data-f="when" name="w-${i.key}"`, whenOf(i.breaks)) : ''}
      ${[...pb, ...i.issues.filter(() => !pb.length).map((x) => x.message)].map((x) => `<p class="warnt">• ${esc(x)}</p>`).join('')}
      ${i.issues.length && !pb.length ? `<label class="check"><input type="checkbox" data-f="ok" ${i.ok ? 'checked' : ''}> C'est correct</label>` : ''}
      ${exists ? '<p class="small">Remplacera la journée déjà enregistrée à cette date.</p>' : ''}
    </section>`;
  }).join('')}
  <button class="btn big" data-a="savedraft" ${todo.length || !work.length ? 'disabled' : ''}>Enregistrer ${work.length} journée${work.length > 1 ? 's' : ''}</button>
  <button class="btn line" data-a="redo">Revenir au texte</button>`;
}

function weekLine(e, d) {
  const mon = mondayOf(e.date);
  const others = D().shifts.filter((s) => s.id !== e.id && s.date >= mon && s.date <= addDays(mon, 6));
  const days = computeDays([...others, { id: '__p', userId: 'me', date: e.date, start: e.start, end: e.end, breaks: pauseBreaks(e.pause, e.when) }], { params: versions() });
  const w = days.reduce((x, y) => x + y.paidMin, 0); const me = days.find((x) => x.shiftId === '__p');
  return row('Total de la semaine', H(w)) + (me?.overtimeMin ? `<p class="small warnt">Ce jour compte ${H(me.overtimeMin)} d'heures supplémentaires.</p>` : '');
}
V.jour = () => {
  const e = S.edit;
  let prev = '';
  if (isValidISODate(e.date) && isValidHHMM(e.start) && isValidHHMM(e.end)) {
    const d = computeDays([{ id: 'p', userId: 'me', date: e.date, start: e.start, end: e.end, breaks: pauseBreaks(e.pause, e.when) }], { params: versions() })[0];
    prev = `<section class="card"><h3>Résultat</h3>${row('Heures payées', H(d.paidMin), 'big')}${d.nightMin ? row('dont nuit', H(d.nightMin)) : ''}${d.sundayMin ? row('dont dimanche', H(d.sundayMin)) : ''}${d.holidayMin ? row('dont jour férié', H(d.holidayMin)) : ''}${d.endsNextDay ? '<p class="small">Le poste se termine le lendemain.</p>' : ''}${current().startRoundUpToHour && parseHHMM(e.start) % 60 ? `<p class="small">Compté à partir de ${pad(Math.min(23, Math.floor(parseHHMM(e.start) / 60) + 1))}h00 (heure pleine).</p>` : ''}${weekLine(e, d)}</section>`;
  }
  return `<form class="card" id="f-day"><h3>${isValidISODate(e.date) ? dayLong(e.date) : 'Nouvelle journée'}</h3><p class="small">${e.id ? 'Modifiez les horaires de ce jour.' : 'Indiquez à quelle heure vous avez commencé et fini.'}</p>
    <label>Date<input type="date" name="date" value="${esc(e.date)}"></label>
    <div class="two"><label>Début<input type="time" name="start" value="${esc(e.start)}"></label><label>Fin<input type="time" name="end" value="${esc(e.end)}"></label></div>
    <p class="small">Si la fin est plus tôt que le début (ex. 19:00 → 07:00), le poste finit le lendemain.</p>
    <label>${current().breaksPaid ? 'Pause <span class="opt">(payée, non déduite)</span>' : 'Pause non payée'}<span class="hint">En heures : 1, 1h30, 0,5…</span><div class="unit"><input name="pause" inputmode="decimal" value="${hoursText(e.pause)}" placeholder="0"><span>heure(s)</span></div></label>
    ${e.pause && !current().breaksPaid ? whenField('name="when"', e.when) + PAUSE_HELP : ''}
    <label><span>Note <span class="opt">(facultatif)</span></span><input name="note" value="${esc(e.note || '')}" placeholder="navire, quai…"></label></form>
  ${prev}<button class="btn big" data-a="saveday">Enregistrer</button>${e.others ? `<p class="small center">Il y a ${e.others + 1} postes ce jour-là : celui-ci est le premier.</p>` : ''}${e.id ? '<button class="btn soft" data-a="copyfrom">Copier cette journée vers d\'autres jours</button><button class="btn soft" data-a="addsame">Ajouter un 2e poste ce jour</button><button class="btn line danger" data-a="rest">Pas travaillé ce jour (repos)</button>' : ''}<button class="btn line" data-a="home">Annuler</button>`;
};

/* ====================== Calendrier : menu, sélection multiple, copie, suppression ====================== */
const shiftsOn = (d) => D().shifts.filter((s) => s.date === d).sort((a, b) => a.start.localeCompare(b.start));
const shiftText = (s) => { const p = pauseMin(s.breaks); return `${s.start.replace(':', 'h')} → ${s.end.replace(':', 'h')}${p ? ` (pause ${hoursText(p)})` : ''}`; };
const dayTag = (d) => { const hol = holidaySet([+d.slice(0, 4)], current().holidays.enabled, current().holidays.extraDates).has(dayNumber(d)); return `${dayLong(d)}${hol ? ' (férié)' : ''}`; };
/** « de Manpower » mais « d'Adecco », « d'Accesud ». */
const deN = (name) => (/^[aeiouyéèh]/i.test(name) ? `d'${name}` : `de ${name}`);
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;
function openDay() { S.editOrig = { ...S.edit, note: S.edit.note || '' }; go('jour'); }
function restoreShifts(list) { const ids = new Set(D().shifts.map((s) => s.id)); D().shifts = D().shifts.concat(list.filter((s) => !ids.has(s.id))); save(); render(); toast('Annulé : journées rétablies.'); }
function selBar() {
  const q = S.sel; const n = q.dates.length;
  if (q.mode === 'copy') return `<div class="selbar" role="region" aria-label="Copie de journée"><p><b>Copier ${esc(dayLong(q.src))}</b> (${esc(shiftsOn(q.src).map(shiftText).join(' + '))}). Touchez les jours où recopier ces horaires.</p><p class="cnt">${plural(n, 'jour choisi', 'jours choisis')}</p>
    <div class="two"><button class="btn line" data-a="selquit">Annuler</button><button class="btn" data-a="selpaste" ${n ? '' : 'disabled'}>Copier sur ${plural(n, 'jour', 'jours')}</button></div></div>`;
  if (q.mode === 'period') return `<div class="selbar" role="region" aria-label="Copie de plusieurs journées"><p><b>Copier ${plural(q.srcs.length, 'journée', 'journées')}</b> vers une autre période. Touchez le jour qui recevra ${esc(dayLong(q.srcs[0]))} : les suivants gardent le même écart.</p>
    <button class="btn line" data-a="selquit">Annuler</button></div>`;
  const withH = q.dates.filter((d) => shiftsOn(d).length).length;
  return `<div class="selbar" role="region" aria-label="Sélection de journées"><p class="cnt">${n ? plural(n, 'journée sélectionnée', 'journées sélectionnées') : 'Touchez les jours à sélectionner'}</p>
    <div class="two"><button class="btn red" data-a="seldel" ${withH ? '' : 'disabled'}>Supprimer</button><button class="btn" data-a="selcopy" ${withH ? '' : 'disabled'}>Copier vers…</button></div>
    <div class="two"><button class="btn line" data-a="selnone" ${n ? '' : 'disabled'}>Tout désélectionner</button><button class="btn line" data-a="selquit">Quitter la sélection</button></div></div>`;
}
function selTap(d) {
  const q = S.sel;
  if (q.mode === 'period') {
    const base = q.srcs[0]; const span = (x) => Math.round((Date.parse(x) - Date.parse(base)) / 864e5);
    copyDays(q.srcs.map((src) => [src, addDays(d, span(src))])); return;
  }
  if (q.mode === 'copy' && d === q.src) { toast('C\'est la journée copiée : choisissez d\'autres jours.'); return; }
  q.dates = q.dates.includes(d) ? q.dates.filter((x) => x !== d) : q.dates.concat(d);
  render();
}
/** Copie les horaires (données saisies, jamais les montants) : chaque destination est recalculée selon SA date. */
async function copyDays(pairs) {
  const rows = pairs.map(([src, dst], i) => { const from = shiftsOn(src); const exist = shiftsOn(dst); return { i, src, dst, from, exist, kind: !from.length ? 'rest' : src === dst ? 'same' : exist.length ? 'conflict' : 'new' }; }).filter((r) => r.kind !== 'same');
  const useful = rows.filter((r) => r.kind !== 'rest'); if (!useful.length) { toast('Rien à copier.'); return; }
  const anyNote = useful.some((r) => r.from.some((s) => s.note));
  const notesBox = anyNote ? '<label class="check"><input type="checkbox" id="cpnotes"> Copier aussi les notes (navire, quai…)</label>' : '';
  let choice = {};
  if (rows.length === 1 && rows[0].kind === 'conflict') {
    const r = rows[0];
    const v = await choose('Cette journée contient déjà des horaires', `Voulez-vous les remplacer par les horaires copiés ? ${dayTag(r.dst)} : ${r.exist.map(shiftText).join(' + ')} → ${r.from.map(shiftText).join(' + ')}`, [['replace', 'Remplacer la journée', 'red'], ['skip', 'Ignorer cette journée']], { html: notesBox, cancel: 'Annuler' });
    if (!v || v === 'skip') { if (v === 'skip') { S.sel = null; render(); toast('Aucune journée copiée.'); } return; }
    choice[r.i] = 'replace';
  } else {
    const list = rows.map((r) => r.kind === 'rest' ? `<li>${esc(dayTag(r.dst))} : jour de repos dans la source → <b>inchangé</b></li>`
      : r.kind === 'new' ? `<li>${esc(dayTag(r.dst))} : vide → <b>${esc(r.from.map(shiftText).join(' + '))}</b></li>`
      : `<li>${esc(dayTag(r.dst))} : <span class="warnt">contient déjà ${esc(r.exist.map(shiftText).join(' + '))}</span><select class="cfl" data-i="${r.i}" aria-label="Que faire pour ce jour"><option value="skip">Ignorer cette journée</option><option value="replace">Remplacer la journée</option></select></li>`).join('');
    const nc = rows.filter((r) => r.kind === 'conflict').length;
    const ok = await ask('Confirmer la copie ?', `Les heures, pauses et majorations seront calculées selon la date de chaque jour (dimanche, férié, nuit, heures sup).${nc ? ` ${plural(nc, 'jour contient', 'jours contiennent')} déjà des horaires : rien n'est remplacé sans votre choix.` : ''}`, 'Copier', false, { html: `<ul class="diff">${list}</ul>${notesBox}` });
    if (!ok) return;
    document.querySelectorAll('#modal select.cfl').forEach((el) => { choice[el.dataset.i] = el.value; });
  }
  const withNotes = !!document.querySelector('#modal #cpnotes')?.checked;
  let added = [], removed = [];
  for (const r of rows) {
    if (r.kind === 'rest') continue;
    if (r.kind === 'conflict') { if (choice[r.i] !== 'replace') continue; removed = removed.concat(r.exist); }
    added = added.concat(r.from.map((s) => ({ id: uuid(), userId: 'me', date: r.dst, start: s.start, end: s.end, breaks: clone(s.breaks || []), note: withNotes ? s.note || null : null, source: 'copy' })));
  }
  if (!added.length) { S.sel = null; render(); toast('Aucune journée copiée.'); return; }
  const gone = new Set(removed.map((s) => s.id));
  D().shifts = D().shifts.filter((s) => !gone.has(s.id)).concat(added); // une seule sauvegarde pour toute l'opération
  save(); S.sel = null; render();
  const days = new Set(added.map((s) => s.date)).size;
  toastUndo(`${plural(days, 'journée copiée', 'journées copiées')}.`, () => { const ids = new Set(added.map((s) => s.id)); D().shifts = D().shifts.filter((s) => !ids.has(s.id)).concat(removed); save(); render(); toast('Copie annulée.'); });
}
async function deleteDays(dates) {
  const days = dates.filter((d) => shiftsOn(d).length).sort(); if (!days.length) return;
  const list = D().shifts.filter((s) => days.includes(s.date)); const n = days.length;
  const text = n === 1 ? `Vous allez supprimer la journée du ${dayLong(days[0]).toLowerCase()}. Cette opération supprimera les horaires enregistrés pour cette journée. Voulez-vous continuer ?`
    : `Vous allez supprimer les ${n} journées sélectionnées. Cette opération supprimera les horaires enregistrés pour ces journées. Voulez-vous continuer ?`;
  const html = `<ul class="diff">${days.map((d) => `<li>${esc(dayTag(d))} : ${esc(shiftsOn(d).map(shiftText).join(' + '))}</li>`).join('')}</ul>${list.some((s) => s.note) ? '<p class="warnt">Les notes de ces journées seront aussi supprimées.</p>' : ''}`;
  if (!(await ask(n === 1 ? 'Supprimer la journée ?' : 'Supprimer les journées ?', text, 'Confirmer la suppression', true, { html }))) return;
  const ids = new Set(list.map((s) => s.id));
  D().shifts = D().shifts.filter((s) => !ids.has(s.id)); // seules les journées choisies, en une seule sauvegarde
  save(); S.sel = null; render();
  toastUndo(`${plural(n, 'journée supprimée', 'journées supprimées')}.`, () => restoreShifts(list));
}
async function dayMenu(d) {
  const list = shiftsOn(d); const has = list.length > 0;
  const v = await choose(dayTag(d), has ? list.map(shiftText).join(' + ') : 'Aucun horaire ce jour.', [
    ['view', 'Afficher la journée'], ['edit', has ? 'Modifier les horaires' : 'Saisir les horaires'],
    ...(has ? [['copy', 'Copier la journée']] : []), ['multi', 'Sélectionner plusieurs journées'], ...(has ? [['del', 'Supprimer la journée', 'line danger']] : [])]);
  if (v === 'view') return showDay(d);
  if (v === 'edit') { const s = list[0]; S.edit = s ? { id: s.id, date: s.date, start: s.start, end: s.end, pause: pauseMin(s.breaks), when: whenOf(s.breaks), note: s.note || '', others: list.length - 1 } : { id: null, date: d, start: '', end: '', pause: 0, note: '' }; openDay(); }
  if (v === 'copy') { S.sel = { mode: 'copy', src: d, dates: [] }; render(); toast('Touchez les jours où copier ces horaires.'); }
  if (v === 'multi') { S.sel = { mode: 'select', dates: [d] }; render(); }
  if (v === 'del') deleteDays([d]);
}
async function showDay(d) {
  const list = shiftsOn(d);
  const days = computeDays(list, { params: versions() });
  const html = list.length ? list.map((s) => { const x = days.find((y) => y.shiftId === s.id) || {}; return `<div class="card" style="padding:12px"><b>${esc(shiftText(s))}</b>${row('Heures payées', H(x.paidMin || 0))}${x.nightMin ? row('dont nuit', H(x.nightMin)) : ''}${x.sundayMin ? row('dont dimanche', H(x.sundayMin)) : ''}${x.holidayMin ? row('dont jour férié', H(x.holidayMin)) : ''}${x.overtimeMin ? row('dont heures sup', H(x.overtimeMin)) : ''}${s.note ? `<p class="small">Note : ${esc(s.note)}</p>` : ''}</div>`; }).join('') : '<p class="small">Pas travaillé ce jour.</p>';
  const v = await choose(dayTag(d), '', [['edit', list.length ? 'Modifier les horaires' : 'Saisir les horaires']], { html });
  if (v === 'edit') { const s = list[0]; S.edit = s ? { id: s.id, date: s.date, start: s.start, end: s.end, pause: pauseMin(s.breaks), when: whenOf(s.breaks), note: s.note || '', others: list.length - 1 } : { id: null, date: d, start: '', end: '', pause: 0, note: '' }; openDay(); }
}
// Appui long sur un jour (doigt immobile ~0,5 s) ; clic droit aussi. Le bouton « Sélectionner plusieurs jours » reste disponible sans appui long.
let LP = null;
document.addEventListener('pointerdown', (e) => {
  const c = e.target.closest('.cell[data-date]'); if (!c || S.view !== 'mois' || S.sel) return;
  LP = { x: e.clientX, y: e.clientY, date: c.dataset.date, fired: false };
  LP.t = setTimeout(() => { if (!LP) return; LP.fired = true; navigator.vibrate?.(15); dayMenu(LP.date); }, 480);
});
document.addEventListener('pointermove', (e) => { if (LP && !LP.fired && Math.hypot(e.clientX - LP.x, e.clientY - LP.y) > 10) { clearTimeout(LP.t); LP = null; } });
document.addEventListener('pointerup', () => { if (!LP) return; if (!LP.fired) { clearTimeout(LP.t); LP = null; return; } LP.suppress = true; setTimeout(() => { LP = null; }, 450); });
document.addEventListener('pointercancel', () => { if (LP && !LP.fired) { clearTimeout(LP.t); LP = null; } });
document.addEventListener('contextmenu', (e) => {
  const c = e.target.closest('.cell[data-date]'); if (!c) return;
  e.preventDefault(); if (LP?.fired || S.sel || S.view !== 'mois') return;
  clearTimeout(LP?.t); LP = { fired: true, suppress: true }; setTimeout(() => { LP = null; }, 450); dayMenu(c.dataset.date);
});
// Le relâchement du doigt après l'appui long ne doit pas « cliquer » sous le menu.
document.addEventListener('click', (e) => { if (LP?.fired && LP.suppress) { e.stopPropagation(); e.preventDefault(); LP = null; } }, true);

/* ---------- Moteur détaillé : affichage des cotisations ligne par ligne ---------- */
const FIAB = { bulletin: 'lu sur votre bulletin', legal: 'taux légal' };
function detailCotisHtml(p) {
  const d = p.detail; const nb = d.lignes.length;
  const ln = (l) => { const base = l.unite === 'h' ? `${fr(Math.round(l.base * 100) / 100)} h × ${fr(l.taux)} €` : `${maskText(euros(Math.round(l.base)))} × ${fr(l.taux)} %`;
    return `<div class="ln"><div><b>${esc(l.libelle)}</b><small>${esc(base)} · ${esc(FIAB[l.fiab] || '')}${l.note ? ' · ' + esc(l.note) : ''}</small></div><b>${l.montantCents > 0 ? '+ ' : '− '}${M(Math.abs(l.montantCents))}</b></div>`; };
  return `<div class="ln"><div><b>Cotisations sociales</b><small>Calculées ligne par ligne (${esc(d.niveauLibelle.toLowerCase())}), dont exonération des heures sup ${M(d.exonerationCents)}.</small></div><b>− ${M(p.contributionsCents)}</b></div>
    <details class="detail-cotis"><summary class="small">Voir le détail des ${nb} lignes de cotisations</summary>${d.lignes.map(ln).join('')}</details>`;
}
function fiabiliteHtml(p) {
  const d = p.detail;
  return `<section class="card"><h3>Fiabilité de l'estimation</h3><p><span class="badge ${d.niveau === 'calibree' ? 'ok' : 'warn'}">${esc(d.niveauLibelle)}</span></p>
    <p class="small">${d.niveau === 'calibree' ? 'Barème reconstitué à partir de vos bulletins de paie :' : 'Aucun bulletin de cette agence : seuls les taux légaux sont appliqués. Basé sur :'} ${esc(d.sources.join(' ; '))}.</p>
    ${d.incertitudes.length ? `<p class="small"><b>Points non vérifiés :</b></p><ul class="small">${d.incertitudes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    <p class="small">Pour passer en « estimation vérifiée », comparez avec le montant reçu (ci-dessous).</p></section>`;
}

/* ====================== Affichage ====================== */
const TABS = [['mois', 'Mes heures', '<path d="M4 6h16M4 12h16M4 18h10"/>'], ['salaire', 'Mon salaire', '<path d="M12 3v18M16.5 7.5c-1-1.3-2.6-2-4.5-2-2.5 0-4.5 1.3-4.5 3.2 0 4.3 9 2.3 9 6.6 0 1.9-2 3.2-4.5 3.2-2 0-3.6-.8-4.5-2.1"/>'], ['profil', 'Profil', '<circle cx="12" cy="8" r="4"/><path d="M4 21c1.4-4 4.4-6 8-6s6.6 2 8 6"/>'], ['reglages', 'Réglages', '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>']];
const TITLES = { coller: 'Coller mon planning', jour: 'Mes heures du jour', releve: 'Télécharger mon relevé', confidentialite: 'Confidentialité' };
function render() {
  if (sb && !store.user && !['newpass', 'oubli', 'lienko'].includes(S.view)) S.view = 'compte';
  else if (store.user && (S.view === 'compte' || S.view === 'oubli' || S.view === 'lienko' || (!D() && S.view !== 'newpass'))) S.view = D() ? 'mois' : 'accueil';
  if (NOHIST.has(S.view)) { NAV.stack = []; S.sel = null; NAV.guards = NAV.guards.filter((g) => g === 'modal'); unwindTo(NAV.guards.length); } // écran de connexion : plus d'écran précédent
  const lock = inMaintenance() ? 'maintenance' : store.user && S.reg?.status === 'suspendu' ? 'suspendu' : store.user && !D() && !on('synchronisation') ? 'attente' : null;
  if (lock) {
    $('#main').innerHTML = V[lock](); $('#tabs').innerHTML = ''; $('#top').hidden = true; $('#top').innerHTML = '';
    document.body.dataset.view = lock; document.body.classList.remove('selmode'); return;
  }
  if (sb && store.user && D() && !identityOk() && !S.idServerMissing && !['completer', 'newpass', 'confidentialite'].includes(S.view)) { S.view = 'completer'; NAV.stack = []; }
  if (S.view === 'completer' && !S.idTried && !S.busy && D() && !Object.keys(identityErrors(identity())).length) { // tout est déjà saisi : envoi automatique, sans attendre un appui
    S.idTried = true; S.busy = true;
    saveIdentity().then((r) => { S.busy = false; if (r.ok) go('mois'); else if (r.missing) { S.idServerMissing = true; D().identitePending = true; save(); go('mois'); } else { S.idMsg = r.msg; render(); } });
  }
  const fk = viewFeature(S.view);
  const keep = {}; // saisie en cours conservée si l'écran se redessine (mot de passe oublié / nouveau mot de passe)
  for (const id of ['f-newpass', 'f-oubli']) { const f = document.getElementById(id); if (f) for (const i of f.querySelectorAll('input[name]')) keep[id + '/' + i.name] = [i.value, i.type]; }
  $('#main').innerHTML = fk && !on(fk) ? offCard(fk) + (S.view !== 'mois' ? '<button class="btn line" data-a="back">Retour</button>' : '') : V[S.view]();
  for (const k in keep) { const [id, n] = k.split('/'); const i = document.querySelector(`#${id} input[name="${n}"]`); if (i && !i.value) { i.value = keep[k][0]; if (id === 'f-newpass' && n !== 'code') i.type = keep[k][1]; } }
  if (Object.keys(keep).some((k) => k.startsWith('f-newpass')) && $('#f-newpass [name=pw]')?.type === 'text') { const b = $('[data-a=pwshow]'); if (b) { b.setAttribute('aria-pressed', 'true'); b.textContent = 'Masquer les mots de passe'; } }
  const inTab = TABS.some(([k]) => k === S.view);
  $('#tabs').innerHTML = D() && inTab ? TABS.filter(([k]) => k === 'mois' || on(VIEW_FEATURE[k])).map(([k, l, ic]) => `<button class="${S.view === k ? 'on' : ''}" data-go="${k}"><svg viewBox="0 0 24 24" aria-hidden="true">${ic}</svg>${l}</button>`).join('') : '';
  $('#top').innerHTML = TITLES[S.view] ? `<button class="back" data-a="back" aria-label="Retour">‹</button>${TITLES[S.view]}` : '';
  $('#top').hidden = !TITLES[S.view];
  document.body.dataset.view = S.view; document.body.classList.toggle('selmode', !!(S.sel && S.view === 'mois'));
  S.formDirty = false;
  syncBadge();
  const wantSel = !!(S.sel && S.view === 'mois'), hasSel = NAV.guards.includes('sel'); // mode sélection : Retour le quitte
  if (wantSel && !hasSel) guardOn('sel'); else if (!wantSel && hasSel) guardOff('sel');
}
/* Navigation : chaque écran ouvert ajoute une entrée à l'historique du téléphone, pour que la touche ou le geste
   Retour (Android) et le balayage arrière (iPhone, dans Safari) reviennent à l'écran précédent. */
const NAV = { stack: [], ready: false, busy: false, idx: 0, guards: [], unwind: 0, queue: [] };
const NOHIST = new Set(['compte', 'accueil', 'newpass', 'completer', 'verrou', 'oubli', 'lienko']);
/* L'écran principal (calendrier) est la première entrée de l'historique : depuis lui, Retour quitte l'application
   en un seul appui (comportement normal d'Android). Fenêtres et mode sélection ajoutent une entrée provisoire,
   retirée sans effet visible quand on les ferme par un bouton. */
function hpush(st) { if (NAV.unwind) NAV.queue.push(st); else history.pushState(st, ''); }
function navPush() { NAV.idx++; hpush({ mh: 2, i: NAV.idx }); }
function unwindTo(n) { const d = NAV.idx - n; if (!NAV.ready || d <= 0) return; NAV.idx = n; NAV.unwind++; history.go(-d); }
function guardOn(type) { if (!NAV.ready) return; NAV.guards.push(type); navPush(); }
function guardOff(type) { const k = NAV.guards.lastIndexOf(type); if (k < 0) return; NAV.guards.splice(k, 1); unwindTo(NAV.idx - 1); }
function initNav() { try { history.replaceState({ mh: 0, i: 0 }, ''); NAV.ready = true; } catch (e) {} }
function go(v, how) {
  if (v !== S.view) {
    S.unlock = false; S.profEdit = false; S.acc = null;
    if (NOHIST.has(v)) { NAV.stack = []; NAV.guards = []; unwindTo(0); }
    else if (!how && NAV.ready && !NOHIST.has(S.view)) { NAV.stack.push(S.view); if (NAV.stack.length > 60) NAV.stack.shift(); navPush(); }
  }
  S.view = v; window.scrollTo(0, 0); render();
}
/** Retour à l'écran précédent (boutons ‹ et Annuler, après un enregistrement). */
function back(fallback = 'mois') { if (NAV.ready && NAV.stack.length) history.back(); else go(fallback, 'replace'); }
function leave(fallback = 'mois') { S.editOrig = null; S.formDirty = false; back(fallback); }
/** Des informations saisies seraient-elles perdues en quittant cet écran ? */
function isDirty() {
  if (S.view === 'jour' && S.editOrig) {
    const f = $('#f-day'); if (!f) return false;
    const now = { date: f.date.value, start: f.start.value, end: f.end.value, pause: parseHours(f.pause.value) ?? -1, note: f.note.value.trim(), when: f.querySelector('[name=when]:checked')?.value || S.edit.when || null };
    const o = S.editOrig; return ['date', 'start', 'end', 'pause', 'note', 'when'].some((k) => (now[k] || null) !== (o[k] || null) && !(k === 'when' && !now.pause));
  }
  if (S.view === 'coller') return !!(S.draft || $('#plan')?.value.trim());
  return !!S.formDirty;
}
window.addEventListener('popstate', async (e) => {
  if (NAV.unwind) { NAV.unwind--; if (!NAV.unwind) { const q = NAV.queue; NAV.queue = []; q.forEach((st) => history.pushState(st, '')); } return; }
  NAV.idx = e.state?.i ?? 0;
  if (NAV.guards.length) {                                       // Retour ferme d'abord la fenêtre ouverte, puis le mode sélection
    const g = NAV.guards.pop();
    if (g === 'modal' && MODAL.cancel) MODAL.cancel(); else if (g === 'sel') { S.sel = null; render(); }
    return;
  }
  if (NAV.busy) { navPush(); return; }
  if (isDirty()) {                                               // ne perd pas une saisie sans prévenir
    navPush(); NAV.busy = true;
    const ok = await ask('Quitter sans enregistrer ?', 'Les informations que vous venez de saisir sur cette page ne seront pas enregistrées.', 'Quitter sans enregistrer', false, { cancel: 'Rester sur la page' });
    NAV.busy = false; if (ok) leave(); return;
  }
  if (NAV.stack.length) { S.editOrig = null; go(NAV.stack.pop(), 'pop'); return; }
  // Écran principal : rien à faire, Retour suivant = sortie (gérée par le téléphone).
});
// Avant que l'application passe en arrière-plan ou se ferme : envoi des dernières saisies (elles restent aussi sur le téléphone).
window.addEventListener('pagehide', () => { try { if (store.user && store.data?.dirty) store.push(); } catch (e) {} });

document.addEventListener('input', (ev) => { if (ev.target.closest('#main form') && S.view !== 'jour') S.formDirty = true; });
function readDay() { const f = $('#f-day'); if (!f) return; Object.assign(S.edit, { date: f.date.value, start: f.start.value, end: f.end.value, pause: parseHours(f.pause.value) ?? S.edit.pause, note: f.note.value, when: f.querySelector('[name=when]:checked')?.value || S.edit.when || null }); if (parseHours(f.pause.value) === null) toast('Pause : écrivez par exemple 1 ou 1h30.', true); }

function exportData() {
  const m = month(); const name = D().name || 'Mes heures';
  const notes = Object.fromEntries(D().shifts.map((s) => [s.id, s.note]));
  return { m, name, notes };
}

/* ====================== Actions ====================== */
document.addEventListener('click', (ev) => {
  const g = ev.target.closest('[data-go]'); if (g) { go(g.dataset.go); return; }
  const b = ev.target.closest('[data-a]'); if (!b || b.disabled) return;
  const ds = b.dataset; const card = b.closest('[data-k]');
  if ((inMaintenance() || (store.user && S.reg?.status === 'suspendu')) && !['cfgretry', 'logout'].includes(ds.a)) return;
  const off = blockedBy(ds.a, ds); if (off) { ev.preventDefault(); toast(offMsg(off), true); return; }
  const A = {
    cfgretry: async () => { toast('Vérification…'); await refreshConfig(); if (store.user) await track('open'); render(); if (!inMaintenance() && S.reg?.status !== 'suspendu') { if (store.user && !D()) { await store.pull(); migrate(); render(); } toast('Service disponible.'); } else toast('Toujours indisponible pour le moment.', true); },
    prev: () => { const i = S.ym.y * 12 + S.ym.m - 2; S.ym = { y: Math.floor(i / 12), m: (i % 12) + 1 }; render(); },
    next: () => { const i = S.ym.y * 12 + S.ym.m; S.ym = { y: Math.floor(i / 12), m: (i % 12) + 1 }; render(); },
    home: () => { S.draft = null; leave(); },
    back: () => { if (isDirty()) { history.back(); return; } leave(); },
    coller: () => { S.draft = null; go('coller'); },
    wprev: () => { S.planText = $('#plan').value; S.week = addDays(S.week, -7); render(); },
    wnext: () => { S.planText = $('#plan').value; S.week = addDays(S.week, 7); render(); },
    analyse: () => {
      const txt = $('#plan').value; S.planText = txt;
      if (!txt.trim()) { toast('Collez d\'abord le texte de votre planning.', true); return; }
      const days = parsePlanning(txt, { referenceDate: today(), weekStart: S.week, source: 'paste' });
      if (!days.length) { toast('Aucune journée reconnue. Chaque ligne doit contenir un jour et des horaires, ex. « Lundi 7h45 - 19h00 ».', true); return; }
      S.draft = days.map((d) => ({ ...d, breaks: pauseBreaks(pauseMin(d.breaks), null), ok: false, removed: false }));
      window.scrollTo(0, 0); render();
    },
    redo: () => { S.draft = null; render(); },
    rm: () => { S.draft.find((i) => i.key === card.dataset.k).removed = true; render(); },
    savedraft: () => {
      const work = S.draft.filter((i) => !i.removed && !i.rest);
      const dates = new Set(work.map((i) => i.date));
      const replaced = D().shifts.filter((s) => dates.has(s.date)).length;
      D().shifts = D().shifts.filter((s) => !dates.has(s.date)).concat(work.map((i) => ({ id: uuid(), userId: 'me', date: i.date, start: i.start, end: i.end, breaks: i.breaks, source: 'paste' })));
      save();
      const first = work.map((i) => i.date).sort()[0];
      S.ym = { y: +first.slice(0, 4), m: +first.slice(5, 7) }; S.draft = null; S.planText = '';
      toast(`${work.length} journée${work.length > 1 ? 's' : ''} enregistrée${work.length > 1 ? 's' : ''}${replaced ? ` (${replaced} remplacée${replaced > 1 ? 's' : ''})` : ''}.`);
      leave();
    },
    pickday: () => {
      if (S.sel) { selTap(ds.date); return; }
      const list = D().shifts.filter((s) => s.date === ds.date);
      if (list.length) { const s = list[0]; S.edit = { id: s.id, date: s.date, start: s.start, end: s.end, pause: pauseMin(s.breaks), when: whenOf(s.breaks), note: s.note || '', others: list.length - 1 }; }
      else S.edit = { id: null, date: ds.date, start: '', end: '', pause: 0, note: '' };
      openDay();
    },
    addsame: () => { S.edit = { id: null, date: S.edit.date, start: '', end: '', pause: 0, note: '' }; S.editOrig = { ...S.edit, note: '' }; render(); },
    copyfrom: () => { const d = S.edit.date; S.editOrig = null; S.sel = { mode: 'copy', src: d, dates: [] }; S.ym = { y: +d.slice(0, 4), m: +d.slice(5, 7) }; leave(); },
    selstart: () => { S.sel = { mode: 'select', dates: [] }; render(); },
    selnone: () => { S.sel.dates = []; render(); },
    selquit: () => { S.sel = null; render(); },
    seldel: () => deleteDays(S.sel.dates),
    selcopy: () => {
      const srcs = S.sel.dates.filter((d) => shiftsOn(d).length).sort();
      if (srcs.length === 1) S.sel = { mode: 'copy', src: srcs[0], dates: [] };
      else S.sel = { mode: 'period', srcs, dates: [] };
      render();
    },
    selpaste: () => copyDays(S.sel.dates.slice().sort().map((d) => [S.sel.src, d])),
    rest: async () => { if (!S.edit.id) { leave(); return; } if (!(await ask('Marquer ce jour en repos ?', 'Les horaires de ce jour seront supprimés.', 'Repos', true))) return; const gone = D().shifts.filter((s) => s.id === S.edit.id); D().shifts = D().shifts.filter((s) => s.id !== S.edit.id); save(); leave(); toastUndo('Jour passé en repos.', () => restoreShifts(gone)); },
    applyagency: async () => {
      const p0 = current(); const k = p0.agency || D().agency || 'autre'; const ag = AGENCIES[k] || AGENCIES.autre;
      if (!(await ask(ag.rules ? `Remettre les règles ${ag.name} ?` : 'Remettre les paramètres provisoires ?', 'Majorations, heures sup, pauses et retenues reprennent les valeurs d\'origine. Votre taux horaire, vos primes et votre impôt à la source sont conservés.', 'Remettre', false, { html: scopeHtml() }))) return;
      const sc = readScope(); keepUndo(ag.rules ? `Règles ${ag.name} remises` : 'Paramètres provisoires remis', [scopeText(sc)]);
      if (sc === 'all') for (const v of D().params) applyRules(v, k); else { const p = clone(p0); applyRules(p, k); addVersion(p); }
      S.unlock = false; save(); toast('Réglages d\'origine remis.'); render();
    },
    changeagency: async () => {
      const k = $('#agency-sel').value; const ag = AGENCIES[k]; const was = AGENCIES[D().agency] || AGENCIES.autre;
      if (k === D().agency) { toast(`${ag.name} est déjà votre agence.`); return; }
      const extra = `${ag.status === 'provisoire' ? `<p class="warnt">Les règles ${esc(deN(ag.name))} sont provisoires : comptage des heures et majorations repris d'Accesud en attendant les justificatifs.</p>` : ag.rules ? '' : `<p class="warnt">Les règles ${esc(deN(ag.name))} ne sont pas connues : paramètres provisoires.</p>`}
        <label class="check"><input type="checkbox" id="agfrom"> Je change vraiment d'agence à partir de ce mois-ci<span class="hint">Cochez seulement si vous avez travaillé chez ${esc(was.name)} avant : les mois passés garderont les règles ${esc(deN(was.name))}.</span></label>`;
      if (!(await ask('Changer d\'agence d\'intérim ?', 'Vous allez changer votre agence d\'intérim. Vos heures déjà enregistrées seront conservées et vos estimations de salaire seront recalculées selon les paramètres de votre nouvelle agence. Voulez-vous continuer ?', 'Confirmer le changement', false, { html: extra }))) { render(); return; }
      const onlyFrom = $('#agfrom')?.checked;
      keepUndo(`Agence : ${was.name} → ${ag.name}`, [onlyFrom ? scopeText('from') : 'tous les mois recalculés', 'taux horaire, primes et impôt à la source conservés']);
      if (onlyFrom) { const p = clone(current()); applyRules(p, k); addVersion(p); }
      else for (const v of D().params) applyRules(v, k);
      D().agency = k; save(); toast(`Agence ${ag.name} enregistrée : estimations recalculées.`); render(); syncRegistry();
    },
    rmind: async () => {
      const o = current(); const ind = (o.indemnities || []).find((i) => i.id === ds.id); if (!ind) return;
      if (!(await ask('Retirer cette prime ?', `${ind.label} ne sera plus comptée.`, 'Retirer', true, { html: scopeHtml() }))) return;
      const sc = readScope(); keepUndo(`Prime retirée : ${ind.label}`, [scopeText(sc)]);
      if (sc === 'all') for (const v of D().params) { v.indemnities = (v.indemnities || []).filter((i) => i.id !== ind.id && i.label !== ind.label); v.custom = true; }
      else { const p = clone(o); p.indemnities = p.indemnities.filter((i) => i.id !== ind.id); p.custom = true; addVersion(p); }
      S.unlock = false; save(); toast('Prime retirée.'); render();
    },
    unlock: async () => {
      if (!(await ask('Modifier les réglages de calcul ?', 'Ces réglages servent à compter vos heures (nuit, dimanche, pauses…) et à estimer votre salaire (majorations, cotisations). Une erreur fausserait tous vos calculs. Ne les modifiez que si votre bulletin de paie montre une règle différente.', 'Je comprends, modifier'))) return;
      S.unlock = true; render();
    },
    relock: () => { S.unlock = false; render(); toast('Rien n\'a été modifié.'); },
    undo: async () => {
      const u = D().undo; if (!u) return;
      if (!(await ask('Revenir aux réglages d\'avant ?', `Annule : ${u.what} (${new Date(u.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}). Vos journées ne changent pas.`, 'Revenir comme avant'))) return;
      Object.assign(D(), { params: u.params, agency: u.agency, interim: u.interim }); delete D().undo;
      D().history = (D().history || []).concat({ at: Date.now(), what: `Annulé : ${u.what}`, changes: [] }).slice(-100);
      S.unlock = false; save(); toast('Réglages d\'avant rétablis.'); render();
    },
    profedit: () => { S.profEdit = true; render(); },
    profcancel: () => { S.profEdit = false; render(); },
    clearf: () => { const i = b.closest('.fx').querySelector('input'); i.value = ''; i.focus(); },
    verrestore: async () => {
      const v = store.versions()[+ds.i]; if (!v) return;
      if (!(await ask('Remettre cette version ?', `${(v.state?.shifts || []).length} journée(s). La version actuelle sera d'abord gardée dans la liste, puis remplacée sur ce téléphone et dans votre compte.`, 'Remettre'))) return;
      const base = store.data?.baseAt, bsig = store.data?.baseSig; store.keepVersion(store.data, 'avant-restauration');
      store.data = { ...v.state, baseAt: base === undefined ? null : base, baseSig: bsig }; store.conflict = null; migrate(); save(); toast('Version remise.'); render();
    },
    resync: async () => { store.err = ''; syncBadge(); await store.push(); if (store.err) toast('Toujours impossible : envoyez-moi une capture du détail.', true); else toast('Enregistré dans votre compte.'); },
    acc: () => { S.acc = ds.v || null; render(); },
    eye: () => {
      S.hide = !S.hide;
      try { localStorage.setItem(PRIV.k + ':etat', S.hide ? 'masque' : 'visible'); } catch (e) {}
      render();
      let first = false; try { first = S.hide && !localStorage.getItem(PRIV.k + ':vu'); if (S.hide) localStorage.setItem(PRIV.k + ':vu', '1'); } catch (e) {}
      toast(S.hide ? (first ? 'Vos montants salariaux sont désormais masqués.' : 'Montants masqués.') : 'Montants affichés.');
    },
    srvtest: async () => { toast('Test en cours…'); await store.pull(); if (store.status === 'ok' && store.data?.dirty) await store.push(); syncBadge(); toast(store.status === 'ok' ? 'Le serveur répond : tout fonctionne.' : serverLine(), store.status !== 'ok'); },
    backup: async () => {
      D().lastBackup = Date.now(); save();
      const { dirty, owner, baseAt, baseSig, ...clean } = D(); await download(`mes-heures-sauvegarde-${today()}.json`, new Blob([JSON.stringify(clean, null, 1)], { type: 'application/json' }));
      render();
    },
    share: async () => {
      const link = SHARE_URL; const text = 'Mes heures : l\'application pour noter tes heures et estimer ton salaire. Installe-la ici :';
      const note = (ch) => { try { sb?.rpc('track_share', { p_channel: ch }).then(() => {}, () => {}); } catch (e) {} };
      try { if (navigator.share) { await navigator.share({ title: 'Mes heures', text, url: link }); note('partage'); return; } } catch (e) { if (e?.name === 'AbortError') return; }
      try { await navigator.clipboard.writeText(text + ' ' + link); note('copie'); toast('Lien copié : collez-le dans un message.'); } catch (e) { toast(link); }
    },
    newday: () => { S.edit = { id: null, date: today(), start: '', end: '', pause: 0, note: '' }; openDay(); },
    editday: () => { const s = D().shifts.find((x) => x.id === ds.id); S.edit = { id: s.id, date: s.date, start: s.start, end: s.end, pause: pauseMin(s.breaks), when: whenOf(s.breaks), note: s.note || '' }; openDay(); },
    saveday: () => {
      readDay(); const e = S.edit;
      if (!isValidISODate(e.date) || !isValidHHMM(e.start) || !isValidHHMM(e.end)) { toast('Indiquez la date, le début et la fin.', true); return; }
      if (e.pause && !e.when && !current().breaksPaid) { toast('Indiquez si la pause est prise avant ou après 22h.', true); return; }
      const shift = { id: e.id || uuid(), userId: 'me', date: e.date, start: e.start, end: e.end, breaks: pauseBreaks(e.pause, e.when), note: e.note.trim() || null, source: 'manual' };
      D().shifts = D().shifts.filter((s) => s.id !== shift.id).concat(shift); save();
      S.ym = { y: +e.date.slice(0, 4), m: +e.date.slice(5, 7) };
      toast('Journée enregistrée.'); leave();
    },
    delday: async () => { if (!(await ask('Supprimer cette journée ?', dayLong(S.edit.date), 'Supprimer', true))) return; D().shifts = D().shifts.filter((s) => s.id !== S.edit.id); save(); toast('Journée supprimée.'); leave(); },
    releve: () => { S.rk = S.rk || 'mois'; S.rd = `${S.ym.y}-${pad(S.ym.m)}-01`; go('releve'); },
    rkind: () => { S.rk = ds.v; if (ds.v !== 'mois' && S.rd.endsWith('-01') && S.ym.y === new Date().getFullYear() && S.ym.m === new Date().getMonth() + 1) S.rd = today(); render(); },
    rpdf: () => releveDownload('pdf'),
    rxlsx: () => releveDownload('xlsx'),
    pdf: () => exportPdf(),
    xlsx: () => exportXls(),
    wipe: async () => { if (!(await ask('Effacer toutes vos données ?', 'Toutes vos journées, vos réglages et vos montants seront supprimés définitivement, sur ce téléphone et dans votre compte. Votre compte, lui, est gardé.', 'Tout effacer', true, { word: 'EFFACER' }))) return; try { if (sb && store.user) { const { error } = await sb.from('user_data').delete().eq('user_id', store.user.id); if (error) throw error; } } catch (e) { toast('Impossible d\'effacer en ligne (connexion ?). Réessayez.', true); return; }
      store.dropPending(); try { localStorage.removeItem(store.versionsKey()); } catch (e) {} store.data = null; store.writeLocal(); go('accueil'); },
    logout: async () => {
      await store.flush();
      if (store.data?.dirty && !(await ask('Se déconnecter ?', 'Vos dernières données ne sont pas encore dans votre compte' + (store.err ? ` (${store.err})` : '') + '. Elles restent gardées sur ce téléphone et seront envoyées quand vous vous reconnecterez avec le même e-mail.', 'Me déconnecter'))) return;
      try { await sb.auth.signOut(); } catch (e) {}
      store.forget(); S.isAdmin = false; S.authMode = 'login'; S.view = 'compte'; render();
    },
    lockon: async () => {
      if (!LOCK.avail) { toast('Déverrouillage biométrique non disponible sur ce téléphone.', true); return; }
      const delay = +($('#lockdelay')?.value ?? 60);
      if (!(await ask('Activer le verrouillage ?', 'Votre téléphone va vous demander de confirmer avec votre empreinte, votre visage ou son code. Mes heures n\'enregistre aucune donnée biométrique.', 'Continuer'))) return;
      try { await enableLock(delay); toast('Verrouillage activé. Il sera demandé à la prochaine ouverture.'); render(); }
      catch (e) { toast(e?.name === 'NotAllowedError' ? 'Activation annulée ou refusée par le téléphone.' : e?.name === 'InvalidStateError' ? 'Ce téléphone a déjà une clé pour Mes heures : réessayez.' : 'Activation impossible sur ce téléphone.', true); }
    },
    locktest: async () => { try { toast((await verifyLock()) ? 'Reconnu : le déverrouillage fonctionne.' : 'Non reconnu.', true); } catch (e) { toast('Non reconnu ou annulé.', true); } },
    lockoff: async () => {
      if (!(await ask('Désactiver le verrouillage ?', 'Mes heures s\'ouvrira sans demander votre empreinte, votre visage ou votre mot de passe.', 'Désactiver'))) return;
      let ok = false;
      if (lockCfg() && LOCK.avail) { try { ok = await verifyLock(); } catch (e) { ok = false; } }
      else { const pw = await askPassword(); if (pw) { try { const { error } = await sb.auth.signInWithPassword({ email: store.user.email, password: pw }); ok = !error; } catch (e) { ok = false; } } }
      if (!ok) { toast('Vérification refusée : verrouillage conservé.', true); return; }
      setLockCfg(null); D().verrou = false; save(); toast('Verrouillage désactivé.'); render();
    },
    delaccount: async () => {
      if (!(await ask('Supprimer votre compte ?', 'Votre compte et tout votre historique seront effacés définitivement, sur ce téléphone et en ligne. Impossible de revenir en arrière.', 'Supprimer', true, { word: 'SUPPRIMER' }))) return;
      try { const { error } = await sb.rpc('delete_my_account'); if (error) throw error; } catch (e) { toast(authError(e), true); return; }
      try { await sb.auth.signOut(); } catch (e) {}
      setLockCfg(null); store.dropPending(); store.forget(false); toast('Compte supprimé.'); S.view = 'compte'; render();
    },
    authmode: () => { S.authMode = ds.v; render(); },
    pwmail: async () => {
      const email = store.user?.email; if (!email) return;
      if (!(await ask('Changer de mot de passe ?', `Un e-mail de confirmation va être envoyé à ${email}. Ouvrez le lien qu'il contient sur ce téléphone : l'application vous demandera alors votre nouveau mot de passe. L'ancien n'est pas nécessaire.`, 'Envoyer le lien'))) return;
      try { const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: APP_URL }); if (error) throw error; toast('E-mail envoyé : ouvrez le lien pour choisir votre nouveau mot de passe (pensez aux courriers indésirables).'); }
      catch (e) { toast(authError(e), true); }
    },
    forgot: () => { const e = $('#f-auth')?.email?.value.trim(); if (e) S.authEmail = e; S.oubliSent = false; S.view = 'oubli'; render(); },
    authback: () => { S.view = 'compte'; S.authMode = 'login'; render(); },
    pwshow: () => { const show = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', String(show)); b.textContent = show ? 'Masquer les mots de passe' : 'Afficher les mots de passe';
      document.querySelectorAll('#f-newpass input[name=pw], #f-newpass input[name=pw2]').forEach((i) => (i.type = show ? 'text' : 'password')); },
  };
  if (A[ds.a]) { ev.preventDefault(); A[ds.a](); }
});

document.addEventListener('submit', async (ev) => {
  ev.preventDefault(); const f = ev.target;
  if (inMaintenance()) { toast('Maintenance en cours : réessayez plus tard.', true); return; }
  const FORM_FEATURE = { 'f-set': 'reglages', 'f-ind': 'reglages', 'f-profil': 'profil', 'f-rate': 'profil', 'f-email': 'profil', 'f-pw': 'profil', 'f-slip': 'salaire', 'f-adj': 'salaire' };
  const need = f.id === 'f-auth' ? (S.authMode === 'signup' ? 'inscription' : 'connexion') : FORM_FEATURE[f.id];
  if (need && !on(need)) { toast(offMsg(need), true); return; }
  if (f.id === 'f-auth' && S.authMode !== 'signup' && !on('synchronisation')) { toast('Connexion impossible pendant la suspension de la synchronisation : réessayez plus tard.', true); return; }
  if (f.id === 'f-auth') {
    const email = f.email.value.trim(), pw = f.pw.value; S.authEmail = email;
    let meta = null;
    if (S.authMode === 'signup') {
      const v = readIdentity(f, {}); S.su = v; const err = identityErrors(v);
      if (Object.keys(err).length) { toast(Object.values(err)[0], true); f.elements[Object.keys(err)[0]]?.focus(); return; }
      meta = { first_name: v.prenom, last_name: v.nom, phone: normPhone(v.tel), interim_number: v.matricule, agency: v.agence, agency_name: v.agence === 'autre' ? v.agenceNom : null };
    }
    if (pw.length < 8) { toast('Mot de passe : 8 caractères minimum.', true); return; }
    S.busy = true; render();
    try {
      if (S.authMode === 'signup') {
        const { data, error } = await sb.auth.signUp({ email, password: pw, options: { emailRedirectTo: APP_URL, data: meta } });
        if (error) throw error;
        if (!data.session) { S.busy = false; S.su = null; S.authMode = 'login'; render(); toast('Compte créé : confirmez votre e-mail avec le lien reçu, puis connectez-vous.'); return; }
        S.su = null;
        store.user = data.session.user;
        const ref = null; // plus d'association à un parrain
        await track('signup', ref);
      } else {
        const { data, error } = await sb.auth.signInWithPassword({ email, password: pw });
        if (error) throw error;
        store.user = data.user;
        try { S.reg = JSON.parse(localStorage.getItem('mes-heures:reg:' + store.user.id) || 'null'); } catch (e) {}
        await track('login');
      }
      await store.pull(); migrate(); syncRegistry(); checkAdmin(); store.shiftSig = JSON.stringify(D()?.shifts || []);
      S.busy = false; S.view = store.data ? 'mois' : 'accueil'; render();
      if (store.data) toast('Connecté : votre historique est à jour.');
    } catch (e) { S.busy = false; render(); toast(authError(e), true); }
    return;
  }
  if (f.id === 'f-oubli') {
    const email = f.email.value.trim(); if (!email) return;
    S.authEmail = email; S.busy = true; render();
    try {
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: APP_URL });
      // Réponse identique que le compte existe ou non. Seules les erreurs techniques (réseau, trop de demandes) sont signalées.
      if (error && !/user not found|not exist/i.test(error.message || '')) throw error;
      S.oubliSent = true; S.oubliWait = Date.now() + 60000; setTimeout(() => { if (S.view === 'oubli') render(); }, 60500);
    } catch (e) { toast(authError(e), true); }
    S.busy = false; render(); return;
  }
  if (f.id === 'f-newpass') {
    const bad = pwProblem(f.pw.value, f.pw2.value); if (bad) { toast(bad, true); return; }
    S.busy = true; render(); const pw = f.pw.value, code = f.code?.value.trim();
    try {
      await checkNpMfa();
      if (S.npMfa) { // la récupération du mot de passe ne contourne jamais la double authentification
        if (!/^\d{6}$/.test(code || '')) throw new Error('MFA_CODE');
        const { data: fl } = await sb.auth.mfa.listFactors(); const fac = (fl?.totp || []).find((x) => x.status === 'verified');
        if (!fac) throw new Error('MFA_CODE');
        const { error: me } = await sb.auth.mfa.challengeAndVerify({ factorId: fac.id, code }); if (me) throw new Error('MFA_CODE');
        S.npMfa = false;
      }
      const { error } = await sb.auth.updateUser({ password: pw }); if (error) throw error;
      try { await sb.auth.signOut({ scope: 'others' }); } catch (e) {} // les autres appareils devront se reconnecter
      S.busy = false; toast('Mot de passe modifié. Les autres appareils connectés à votre compte ont été déconnectés.');
      S.view = store.data ? 'mois' : 'accueil'; render();
    } catch (e) { S.busy = false; render(); toast(e.message === 'MFA_CODE' ? 'Code de double authentification incorrect ou expiré.' : authError(e), true); }
    return;
  }
  if (f.id === 'f-ident') {
    const v = readIdentity(f, identity()); const err = identityErrors(v);
    if (Object.keys(err).length) { S.idMsg = Object.values(err)[0]; render(); return; }
    const d = D(); d.name = v.prenom; d.profile = { ...(d.profile || {}), nom: v.nom, tel: normPhone(v.tel), matricule: v.matricule };
    if (v.agence === 'autre') d.profile.agenceNom = v.agenceNom; else delete d.profile.agenceNom;
    if (!AGENCIES[d.agency]) d.agency = v.agence;
    save();                                                   // gardé sur le téléphone avant tout envoi : rien n'est perdu
    S.busy = true; S.idMsg = ''; render();
    const r = await saveIdentity(); S.busy = false;
    if (r.ok) { S.idMsg = ''; toast('Profil complété. Merci !'); go('mois'); }
    else if (r.missing) { S.idServerMissing = true; S.idMsg = ''; D().identitePending = true; save(); toast('Informations gardées : elles seront envoyées dès que le serveur sera prêt.'); go('mois'); } // serveur pas encore migré : on ne bloque pas
    else { S.idMsg = r.msg; render(); }
    return;
  }
  if (f.id === 'f-start') {
    const cents = Math.round(num(f.rate.value) * 100);
    if (!(cents > 0)) { toast('Indiquez votre taux horaire, ex. 12,31.', true); return; }
    const p = defaultPayParams('2000-01-01', cents);
    const m0 = identity(null);
    const prof = Object.fromEntries(Object.entries({ nom: m0.nom, tel: normPhone(m0.tel) || m0.tel, matricule: m0.matricule, agenceNom: f.agency.value === 'autre' ? m0.agenceNom : '' }).filter(([, v]) => v));
    store.data = { name: tidy(f.elements.name.value), profile: prof, params: [p], shifts: [], slips: {}, interim: true, agency: f.agency.value, rulesV: 10, history: [], baseAt: null };
    applyAgency(store.data);
    save();
    if (identityOk() || Object.keys(identityErrors(identity())).length) { go('mois'); return; }
    S.busy = true; render(); const r = await saveIdentity(); S.busy = false; S.idMsg = r.ok || r.missing ? '' : r.msg; if (r.missing) { S.idServerMissing = true; D().identitePending = true; save(); }
    if (r.ok && !AGENCIES[f.agency.value].rules) toast('Règles de cette agence pas encore vérifiées : montants provisoires. Voir Réglages.', false);
    go('mois');
  }
  if (f.id === 'f-adj') {
    const a = Math.round(num(f.acompte.value || '0') * 100), r = Math.round(num(f.retenues.value || '0') * 100);
    if (!(a >= 0 && r >= 0 && a < 1e7 && r < 1e7)) { toast('Montants invalides.', true); return; }
    D().adjust = D().adjust || {}; if (a || r) D().adjust[adjKey()] = { acompteCents: a, retenuesCents: r }; else delete D().adjust[adjKey()];
    save(); render(); toast('Enregistré : le net à payer estimé tient compte de l\'acompte et des retenues.'); return;
  }
  if (f.id === 'f-slip') {
    const v = f.paid.value.trim(); const k = `${S.ym.y}-${S.ym.m}`;
    if (v) D().slips[k] = Math.round(num(v) * 100); else delete D().slips[k];
    save(); render();
  }
  if (f.id === 'f-set') {
    if (!S.unlock) return;
    const o = current(); const p = clone(o);
    const rd = (name, label, min, max, unit = '%') => { const raw = f[name].value.trim(); const v = num(raw); if (raw === '' || !isFinite(v) || v < min || v > max) throw `${label} : indiquez une valeur entre ${fr(min)} et ${fr(max)} ${unit}.`; return v; };
    try {
      p.premiums = { ...p.premiums, sundayPct: rd('sunday', 'Dimanche', 100, 300), holidayPct: rd('holiday', 'Jour férié', 100, 300), nightPct: rd('night', 'Nuit', 100, 300), saturdayPct: rd('saturday', 'Samedi', 100, 300), stacking: f.stacking.value, priority: ['night', 'holiday', 'sunday', 'saturday'] };
      if (!isValidHHMM(f.nstart.value) || !isValidHHMM(f.nend.value) || f.nstart.value === f.nend.value) throw 'Indiquez le début et la fin des heures de nuit.';
      p.night = { start: f.nstart.value, end: f.nend.value };
      const up = p.overtime.tranches[0]?.upToHours ?? 43;
      p.overtime = { ...p.overtime, enabled: f.ot.checked, weeklyThresholdHours: rd('thr', 'Heures sup à partir de', 20, 48, 'h'), tranches: [{ upToHours: up, ratePct: rd('t1', 'Heures sup, 1re tranche', 100, 300) }, { upToHours: null, ratePct: rd('t2', 'Heures sup, 2e tranche', 100, 300) }] };
      p.interim = { ...p.interim, ifmEnabled: false, ifmPct: rd('ifmPct', 'Taux IFM', 0, 20), iccpEnabled: false, iccpPct: rd('iccpPct', 'Taux congés payés', 0, 20) };
      p.net = { contributionsPct: rd('contrib', 'Cotisations sociales', 5, 40), withholdingTaxPct: rd('pas', 'Impôt à la source', 0, 45) };
    } catch (e) { toast(String(e), true); return; }
    p.breaksPaid = f.paidb.checked; p.startRoundUpToHour = f.round.checked;
    const interim = f.interim.checked; const ref = agencyRef();
    const diffs = SETTINGS.filter(([, g]) => g(o) !== g(p));
    const list = diffs.map(([l, g, fmt, rule]) => `<li>${l} : ${esc(fmt(g(o)))} → <b>${esc(fmt(g(p)))}</b>${rule && ref && g(ref.p) !== g(p) ? `<br><small>⚠ Règle ${esc(ref.name)} : ${esc(fmt(g(ref.p)))}</small>` : ''}</li>`);
    const texts = diffs.map(([l, g, fmt]) => `${l} : ${fmt(g(o))} → ${fmt(g(p))}`);
    if (interim !== !!D().interim) { list.push(`<li>IFM et congés payés : <b>${interim ? 'affichés' : 'masqués'}</b></li>`); texts.push(`IFM et congés payés ${interim ? 'affichés' : 'masqués'}`); }
    if (!list.length) { S.unlock = false; toast('Aucun changement.'); render(); return; }
    if (!(await ask('Confirmer ces changements ?', 'Vos estimations seront recalculées à partir de vos heures enregistrées. Vous pourrez revenir en arrière avec « Revenir comme avant ».', 'Enregistrer', false, { html: `<ul class="diff">${list.join('')}</ul>${scopeHtml()}` }))) return;
    const sc = readScope(); texts.push(scopeText(sc));
    keepUndo('Réglages de calcul modifiés', texts);
    if (sc === 'all') for (const v of D().params) { for (const d of diffs) d[4](v, p); v.custom = true; }
    else { p.custom = true; addVersion(p); }
    D().interim = interim;
    S.unlock = false; save(); toast('Réglages enregistrés.'); render();
  }
  if (f.id === 'f-ind') {
    const label = f.label.value.trim(); const raw = f.amount.value.trim(); const cents = Math.round(num(raw) * 100);
    if (!label) { toast('Indiquez le nom de la prime.', true); return; }
    if (!raw || !(cents >= 1 && cents <= 50000)) { toast('Montant : entre 0,01 et 500 €.', true); return; }
    const PER = { paidHour: 'par heure payée', workedDay: 'par jour travaillé', month: 'par mois' };
    const ind = { id: uuid(), label, amountCents: cents, per: f.per.value, subjectToContributions: f.subject.checked, inIndemnityBase: f.inbase.checked };
    const desc = `${label} : ${euros(cents)} ${PER[ind.per]}${ind.subjectToContributions ? '' : ', non soumise à cotisations'}`;
    if (!(await ask('Ajouter cette prime ?', `${desc}.`, 'Ajouter', false, { html: scopeHtml() }))) return;
    const sc = readScope(); keepUndo(`Prime ajoutée : ${label}`, [desc, scopeText(sc)]);
    if (sc === 'all') for (const v of D().params) { v.indemnities = [...(v.indemnities || []), { ...ind }]; v.custom = true; }
    else { const p = clone(current()); p.indemnities = [...(p.indemnities || []), ind]; p.custom = true; addVersion(p); }
    S.unlock = false; save(); toast('Prime ajoutée.'); render();
  }
  if (f.id === 'f-profil') {
    const vals = Object.fromEntries(PROFILE.map(([k]) => [k, tidy(f.elements[k].value)]));
    if (f.elements.agenceNom) vals.agenceNom = tidy(f.elements.agenceNom.value);
    const v = { ...identity(), prenom: vals.name, nom: vals.nom, tel: vals.tel, matricule: vals.matricule, agenceNom: vals.agenceNom ?? identity().agenceNom };
    const err = identityErrors(v);
    if (Object.keys(err).length) { toast(Object.values(err)[0], true); return; }
    if (vals.metier === '' && profVal('metier') && !(await ask('Retirer cette information ?', 'Métier', 'Retirer'))) return;
    D().name = v.prenom; vals.tel = normPhone(v.tel); if (D().agency !== 'autre') delete vals.agenceNom;
    D().profile = Object.fromEntries(Object.entries(vals).filter(([k, x]) => k !== 'name' && x));
    S.profEdit = false; save(); render();
    const r = await saveIdentity();
    if (r.ok) toast('Informations enregistrées.'); else { D().identitePending = true; save(); toast('Enregistré sur ce téléphone ; envoi au serveur dès que la connexion revient.', true); }
  }
  if (f.id === 'f-rate') {
    const o = current(); const raw = f.rate.value.trim(); const cents = Math.round(num(raw) * 100);
    if (!raw || !(cents >= 500 && cents <= 20000)) { toast('Taux horaire : indiquez un montant entre 5 et 200 €, ex. 12,31.', true); return; }
    if (cents === o.hourlyRateCents) { toast('Taux inchangé.'); return; }
    const ch = Math.round(((cents - o.hourlyRateCents) / o.hourlyRateCents) * 100);
    const warn = Math.abs(ch) >= 20 ? `<p class="warnt">⚠ ${ch > 0 ? 'Hausse' : 'Baisse'} de ${Math.abs(ch)} % : vérifiez le montant et la virgule.</p>` : '';
    const sc = f.querySelector('[name=rscope]:checked')?.value || 'all'; const from = f.from.value || monthStart();
    if (sc === 'from' && !isValidISODate(from)) { toast('Indiquez la date de début du nouveau taux.', true); return; }
    const when = sc === 'all' ? 'pour tous vos mois : toutes vos estimations seront recalculées' : `à partir du ${formatDateFR(from)} (jours déjà saisis depuis cette date compris) ; les jours d'avant ne changent pas`;
    if (!(await ask('Changer votre taux horaire ?', `De ${euros(o.hourlyRateCents)} à ${euros(cents)} de l'heure, ${when}.`, 'Changer', false, { html: warn }))) { render(); return; }
    keepUndo('Taux horaire changé', [`${euros(o.hourlyRateCents)} → ${euros(cents)}`, scopeText(sc, from)]);
    if (sc === 'all') for (const v of D().params) v.hourlyRateCents = cents;
    else { const p = clone(resolveParams(versions(), from)); p.hourlyRateCents = cents; addVersion(p, from); }
    save(); toast('Taux horaire enregistré : montants recalculés.'); render();
  }
  if (f.id === 'f-email' || f.id === 'f-pw') {
    const reauth = async () => { const { error } = await sb.auth.signInWithPassword({ email: store.user.email, password: f.pw.value }); if (error) throw (/invalid login/i.test(error.message) ? 'Mot de passe actuel incorrect.' : error); };
    try {
      if (f.id === 'f-email') {
        const email = f.email.value.trim();
        if (email.toLowerCase() === (store.user.email || '').toLowerCase()) { toast('C\'est déjà votre e-mail.', true); return; }
        await reauth();
        const { data, error } = await sb.auth.updateUser({ email }, { emailRedirectTo: APP_URL }); if (error) throw error;
        if (data.user?.email === email) { store.user = data.user; toast('E-mail modifié.'); } else toast('Ouvrez le lien de confirmation reçu par e-mail pour valider le changement.');
      } else {
        if (f.npw.value.length < 8) { toast('Nouveau mot de passe : 8 caractères minimum.', true); return; }
        if (f.npw.value !== f.npw2.value) { toast('Les deux nouveaux mots de passe ne sont pas identiques.', true); return; }
        await reauth();
        const { error } = await sb.auth.updateUser({ password: f.npw.value }); if (error) throw error;
        toast('Mot de passe modifié. Notez-le.');
      }
      S.acc = null; render();
    } catch (e) { toast(typeof e === 'string' ? e : authError(e), true); }
  }
});

document.addEventListener('change', (ev) => {
  if (ev.target.name === 'agence') { const l = ev.target.form?.querySelector('.agnom'); if (l) { const autre = ev.target.value === 'autre'; l.hidden = !autre; l.querySelector('input').required = autre; } return; }
  if (ev.target.id === 'lockdelay') { const c = lockCfg(); if (c) { c.delay = +ev.target.value; setLockCfg(c); toast('Délai de verrouillage enregistré.'); } return; }
  if (ev.target.id === 'privpref') { try { localStorage.setItem(PRIV.k + ':demarrage', ev.target.value); localStorage.setItem(PRIV.k + ':etat', S.hide ? 'masque' : 'visible'); } catch (e) {} toast(ev.target.value === 'masque' ? 'Les montants seront masqués à chaque ouverture.' : 'Votre dernier choix sera gardé.'); return; }
  const el = ev.target; const card = el.closest('[data-k]');
  if (card && S.draft) {
    const it = S.draft.find((i) => i.key === card.dataset.k); const f = el.dataset.f;
    if (f === 'pause') { const n = parseHours(el.value); if (n === null) { toast('Pause : écrivez par exemple 1 ou 1h30.', true); render(); return; } it.breaks = pauseBreaks(n, whenOf(it.breaks)); it.issues = it.issues.filter((x) => x.field !== 'break'); }
    else if (f === 'when') { it.breaks = pauseBreaks(pauseMin(it.breaks), el.value); }
    else if (f === 'ok') it.ok = el.checked;
    else { it[f] = el.value || null; const clear = { date: ['date'], start: ['start', 'general'], end: ['end', 'general'] }[f] || []; it.issues = it.issues.filter((x) => !clear.includes(x.field)); }
    render(); return;
  }
  if (el.id === 'restore' && el.files && el.files[0]) {
    el.files[0].text().then(async (txt) => {
      let d; try { d = JSON.parse(txt); } catch (e) { toast('Fichier illisible.', true); return; }
      if (!d || !Array.isArray(d.shifts) || !Array.isArray(d.params)) { toast('Ce fichier n\'est pas une sauvegarde « Mes heures ».', true); return; }
      if (!(await ask('Restaurer cette sauvegarde ?', `${d.shifts.length} journée(s). Les données actuelles de ce téléphone seront remplacées.`, 'Restaurer', true))) return;
      // La version actuelle est gardée avant d'être remplacée (Profil → Versions gardées) ; la sauvegarde part comme une modification normale.
      const base = store.data?.baseAt, bsig = store.data?.baseSig; store.keepVersion(store.data, 'avant-restauration'); const { dirty, owner, baseAt, baseSig, ...clean } = d;
      store.data = { ...clean, baseAt: base === undefined ? null : base, baseSig: bsig }; migrate(); save(); toast('Sauvegarde restaurée.'); go('mois');
    });
    return;
  }
  if (el.id === 'rdate' && el.value) { S.rd = el.value.length === 7 ? el.value + '-01' : el.value; render(); return; }
  if (el.form?.id === 'f-day') { readDay(); render(); }
});


/* ====================== Relevé d'heures à télécharger (sans taux ni salaire) ====================== */
function releveRange(kind, date) {
  if (kind === 'jour') return { from: date, to: date, title: `Relevé d'heures du ${dayLong(date).toLowerCase()} ${date.slice(0, 4)}`, file: `releve-heures-${date}` };
  if (kind === 'semaine') { const m = mondayOf(date), e = addDays(m, 6); return { from: m, to: e, title: `Relevé d'heures — semaine du ${formatDateFR(m)} au ${formatDateFR(e)}`, file: `releve-heures-semaine-${m}` }; }
  const y = +date.slice(0, 4), mo = +date.slice(5, 7);
  return { from: `${y}-${pad(mo)}-01`, to: `${y}-${pad(mo)}-${pad(daysInMonth(y, mo))}`, title: `Relevé d'heures — ${monthLabel(y, mo)}`, file: `releve-heures-${y}-${pad(mo)}` };
}
function releveData(kind, date) {
  const r = releveRange(kind, date);
  const prm = current();
  const days = computeDays(D().shifts.filter((s) => s.date >= r.from && s.date <= r.to), { params: versions() });
  const years = [...new Set([+r.from.slice(0, 4), +r.to.slice(0, 4)])];
  const hol = holidaySet(years, prm.holidays.enabled, prm.holidays.extraDates);
  const notes = Object.fromEntries(D().shifts.map((s) => [s.id, s]));
  const rows = []; const tot = { paid: 0, night: 0, sun: 0, hol: 0, days: 0 };
  let week = null; let wk = { paid: 0, night: 0, sun: 0, hol: 0 };
  const flush = () => { if (kind === 'mois' && week) rows.push({ week: true, label: `Total semaine du ${formatDateFR(week).slice(0, 5)}`, ...wk }); wk = { paid: 0, night: 0, sun: 0, hol: 0 }; };
  for (let d = r.from; d <= r.to; d = addDays(d, 1)) {
    if (kind === 'mois' && mondayOf(d) !== week) { if (week) flush(); week = mondayOf(d); }
    const list = days.filter((x) => x.date === d);
    const hname = hol.get(dayNumber(d));
    if (!list.length) { rows.push({ date: d, rest: true, obs: [weekdayOf(d) === 0 && 'dimanche', hname].filter(Boolean).join(' · ') }); continue; }
    for (const x of list) {
      const s = notes[x.shiftId];
      const obs = [weekdayOf(d) === 0 && 'dimanche', hname && `férié : ${hname}`, x.endsNextDay && 'fin le lendemain', s?.note].filter(Boolean).join(' · ');
      rows.push({ date: d, start: s.start, end: s.end, pause: x.unpaidBreakMin, paid: x.paidMin, night: x.nightMin, sun: x.sundayMin, hol: x.holidayMin, obs });
      for (const o of [tot, wk]) { o.paid += x.paidMin; o.night += x.nightMin; o.sun += x.sundayMin; o.hol += x.holidayMin; }
      tot.days++;
    }
  }
  flush();
  const rules = [`Heures de nuit : ${prm.night.start.replace(':', 'h')} à ${prm.night.end.replace(':', 'h')}.`, prm.startRoundUpToHour ? 'Début compté à partir de l\'heure pleine (ex. 7h45 → 8h00).' : '', prm.breaksPaid ? 'Pauses payées (non déduites).' : 'Pauses déduites.'].filter(Boolean).join(' ');
  return { ...r, rows, tot, rules };
}
const HD = (m) => (m ? H(m) : '');
V.releve = () => {
  const k = S.rk || 'mois'; const date = S.rd || `${S.ym.y}-${pad(S.ym.m)}-01`;
  const data = releveData(k, date);
  const preview = data.rows.filter((r) => !r.rest && !r.week).slice(0, 40).map((r) => `<div class="ln"><div><b>${dayShort(r.date)}/${r.date.slice(5, 7)} · ${r.start} → ${r.end}</b><small>${[r.night && `nuit ${H(r.night)}`, r.sun && `dimanche ${H(r.sun)}`, r.hol && `férié ${H(r.hol)}`, r.pause && `pause ${H(r.pause)}`].filter(Boolean).join(' · ')}</small></div><b>${H(r.paid)}</b></div>`).join('');
  return `<section class="card"><h3>Quelle période ?</h3>
    <div class="seg3">${[['jour', 'Un jour'], ['semaine', 'Une semaine'], ['mois', 'Un mois']].map(([v, l]) => `<button class="${k === v ? 'on' : ''}" data-a="rkind" data-v="${v}">${l}</button>`).join('')}</div>
    ${k === 'mois' ? `<label>Mois<input type="month" id="rdate" value="${date.slice(0, 7)}"></label>` : `<label>${k === 'jour' ? 'Jour' : 'Un jour de la semaine'}<input type="date" id="rdate" value="${date}"></label>`}
    <p class="small">${esc(data.title)}</p></section>
  <section class="card"><h3>Contenu</h3>
    <p class="small">Chaque journée avec ses heures de début et de fin, la pause, le total, et le détail des heures de nuit, de dimanche et de jours fériés. Aucun taux horaire ni montant n'y figure.</p>
    ${row('Journées travaillées', String(data.tot.days))}${row('Heures', H(data.tot.paid))}${row('dont nuit', H(data.tot.night))}${row('dont dimanche', H(data.tot.sun))}${row('dont jours fériés', H(data.tot.hol))}
    ${preview ? `<details><summary class="small">Voir le détail</summary>${preview}</details>` : '<p class="small">Aucune journée sur cette période.</p>'}</section>
  <div class="two"><button class="btn" data-a="rpdf">Télécharger en PDF</button><button class="btn soft" data-a="rxlsx">Télécharger en Excel</button></div>
  <button class="btn line" data-a="home">Retour</button>`;
};
async function releveDownload(fmt) {
  const k = S.rk || 'mois'; const date = S.rd || `${S.ym.y}-${pad(S.ym.m)}-01`;
  const data = releveData(k, date);
  const pr = D().profile || {};
  const who = [[D().name, pr.nom].filter(Boolean).join(' '), pr.matricule && `n° ${pr.matricule}`, (AGENCIES[D().agency] || {}).name].filter(Boolean).join(' · ');
  const head = ['Date', 'Jour', 'Début', 'Fin', 'Pause', 'Heures', 'dont nuit', 'dont dimanche', 'dont férié', 'Observations'];
  const body = data.rows.map((r) => r.week ? [r.label, '', '', '', '', H(r.paid), HD(r.night), HD(r.sun), HD(r.hol), '']
    : r.rest ? [formatDateFR(r.date), FR_WEEKDAYS_SHORT[weekdayOf(r.date)], '', '', '', '', '', '', '', r.obs ? `repos · ${r.obs}` : 'repos']
      : [formatDateFR(r.date), FR_WEEKDAYS_SHORT[weekdayOf(r.date)], r.start.replace(':', 'h'), r.end.replace(':', 'h'), HD(r.pause), H(r.paid), HD(r.night), HD(r.sun), HD(r.hol), r.obs]);
  const total = ['TOTAL', `${data.tot.days} j`, '', '', '', H(data.tot.paid), HD(data.tot.night), HD(data.tot.sun), HD(data.tot.hol), ''];
  if (fmt === 'xlsx') {
    if (!window.XLSX) { toast('Export indisponible pour le moment (connexion ?).', true); return; }
    const ws = XLSX.utils.aoa_to_sheet([[data.title], [who], [], head, ...body, total, [], [data.rules], ['Relevé établi par le salarié.']]);
    ws['!cols'] = [18, 6, 7, 7, 7, 8, 9, 12, 9, 40].map((w) => ({ wch: w }));
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Relevé');
    await download(data.file + '.xlsx', new Blob([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    return;
  }
  if (!window.jspdf) { toast('Export indisponible pour le moment (connexion ?).', true); return; }
  const doc = new jspdf.jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  doc.setFontSize(14); doc.text(data.title, 12, 14);
  doc.setFontSize(9); if (who) doc.text(who, 12, 20);
  doc.autoTable({ startY: 24, head: [head], body: [...body, total], styles: { fontSize: 8, cellPadding: 1.3 }, headStyles: { fillColor: [20, 54, 92] }, columnStyles: { 9: { cellWidth: 70 } },
    didParseCell: (c) => {
      if (c.section !== 'body') return;
      const r = data.rows[c.row.index];
      if (!r) { c.cell.styles.fillColor = [20, 54, 92]; c.cell.styles.textColor = 255; c.cell.styles.fontStyle = 'bold'; return; }
      if (r.week) { c.cell.styles.fillColor = [226, 234, 242]; c.cell.styles.fontStyle = 'bold'; }
      else if (r.rest) c.cell.styles.textColor = 150;
      else if (r.sun || r.hol) c.cell.styles.fillColor = [255, 241, 226];
    } });
  doc.setFontSize(8); doc.text(doc.splitTextToSize(data.rules + ' Relevé établi par le salarié.', 270), 12, doc.lastAutoTable.finalY + 6);
  await download(data.file + '.pdf', doc.output('blob'));
}

/* ====================== Exports ====================== */
async function exportPdf() {
  if (!window.jspdf) { toast('Export indisponible pour le moment (connexion ?).', true); return; }
  const { m, name, notes } = exportData();
  const doc = new jspdf.jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  doc.setFontSize(14); doc.text(`Relevé d'heures — ${monthLabel(m.year, m.month)}${D().name ? ' — ' + D().name : ''}`, 12, 14);
  const rows = buildReleveRows(m, notes);
  doc.autoTable({ startY: 20, head: [['Date', 'Jour', 'Début', 'Fin', 'Pause', 'Total jour', 'H. normales', 'H. majorées', 'Observations']], body: rows.map((r) => [r.date, r.jour, r.debut, r.fin, r.pause, r.total, r.normales, r.majorees, r.observations]),
    styles: { fontSize: 7.5, cellPadding: 1.2 }, headStyles: { fillColor: [20, 54, 92] }, columnStyles: { 8: { cellWidth: 80 } },
    didParseCell: (c) => { const r = rows[c.row.index]; if (c.section !== 'body' || !r) return; if (r.kind === 'week') { c.cell.styles.fillColor = [232, 238, 245]; c.cell.styles.fontStyle = 'bold'; } if (r.kind === 'month') { c.cell.styles.fillColor = [20, 54, 92]; c.cell.styles.textColor = 255; c.cell.styles.fontStyle = 'bold'; } if (r.kind === 'rest') c.cell.styles.textColor = 150; } });
  const p = m.pay; const eur = (c) => euros(c).replace(/ /g, ' ');
  doc.autoTable({ head: [['Salaire estimé', 'Base', 'Montant']], body: [...p.lines.map((l) => [l.label, l.base || '', eur(l.amountCents)]), ['Total brut estimé', '', eur(p.grossCents)], ...(p.detail?.lignes ? p.detail.lignes.map((l) => [l.libelle, l.unite === 'h' ? `${String(Math.round(l.base * 100) / 100).replace('.', ',')} h × ${String(l.taux).replace('.', ',')} €` : `${eur(Math.round(l.base))} × ${String(l.taux).replace('.', ',')} %`, (l.montantCents > 0 ? '+ ' : '- ') + eur(Math.abs(l.montantCents))]).concat([['Total des cotisations (' + p.detail.niveauLibelle.toLowerCase() + ')', '', '- ' + eur(p.contributionsCents)]]) : [['Cotisations estimées', String(m.paramsUsed.net.contributionsPct).replace('.', ',') + ' % du brut', '- ' + eur(p.contributionsCents)]]), ['Net estimé avant impôt', '', eur(p.netBeforeTaxCents)], ...(p.detail?.lignes && (p.detail.acompteCents || p.detail.retenuesCents) ? [['Acompte et autres retenues', '', '- ' + eur(p.detail.acompteCents + p.detail.retenuesCents)], ['Net à payer estimé', '', eur(p.detail.netAPayerCents)]] : [])], styles: { fontSize: 8 }, headStyles: { fillColor: [20, 54, 92] }, tableWidth: 150 });
  doc.setFontSize(7); doc.text((reliabilityOf(m.paramsUsed).provisional ? 'ESTIMATION PROVISOIRE : règles de paie de l\'agence non vérifiées. ' : '') + 'Estimation indicative sans valeur contractuelle : ce n\'est pas une promesse de salaire, un écart avec la paie réelle est possible. Seuls le bulletin de paie et le contrat de mission font foi.', 12, doc.lastAutoTable.finalY + 6);
  await download(exportFileName(m, name, 'pdf'), doc.output('blob'));
}
async function exportXls() {
  if (!window.XLSX) { toast('Export indisponible pour le moment (connexion ?).', true); return; }
  const { m, name, notes } = exportData();
  const aoa = buildReleveSheet(m, name, notes);
  if (reliabilityOf(m.paramsUsed).provisional) aoa.push([], ['ESTIMATION PROVISOIRE : règles de paie de l\'agence non vérifiées.']);
  aoa.push([], [AVERTISSEMENT]);
  const wb = XLSX.utils.book_new(); const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [18, 6, 7, 7, 9, 12, 13, 13, 40].map((w) => ({ wch: w })); XLSX.utils.book_append_sheet(wb, ws, 'Relevé');
  await download(exportFileName(m, name, 'xlsx'), new Blob([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
}

/* ====================== Démarrage ====================== */
// Règles de l'entreprise : nuit de 22 h à 5 h ; nuit, dimanche et férié payés double (sans cumul).
// Heures sup : +25 % de la 36e à la 43e heure de la semaine, +50 % à partir de la 44e.
// IFM et congés payés : versés en fin de mission, affichés à part. Retenues 17,9 % (bulletin d'octobre 2026).
function migrate() {
  const d = store.data; if (!d) return;
  let changed = false;
  if ((d.rulesV || 0) < 8) { if (d.interim === undefined) d.interim = true; d.agency = d.agency || 'accesud'; d.rulesV = 8; applyAgency(d); changed = true; }
  // v9 : chaque version de réglages garde son agence et son état (modifiée ou non) ; valeurs inchangées.
  if (d.rulesV < 9) {
    for (const p of d.params) { if (!p.agency) { p.agency = d.agency || 'autre'; p.agencyVersion = d.agencyVersion || 0; p.custom = !!d.custom; } if (!p.indemnities) p.indemnities = []; }
    d.history = d.history || []; delete d.custom; delete d.agencyVersion; d.rulesV = 9; changed = true;
  }
  // v10 : cotisations 19,94 % (bulletin Accesud de novembre 2026). Remplace l'ancien taux PAR DÉFAUT de l'agence, même si
  // d'autres réglages ont été modifiés (prime ajoutée…) ; un taux choisi à la main par la personne est conservé.
  if (d.rulesV < 10) {
    const OLD = { accesud: 17.9, adecco: 22, manpower: 22 }; const done = [];
    for (const p of d.params) {
      if (OLD[p.agency] != null && p.net && p.net.contributionsPct === OLD[p.agency]) {
        done.push(`${AGENCIES[p.agency].name} (réglages du ${p.validFrom}) : ${fr(OLD[p.agency])} % → ${fr(COTIS_REF)} %`);
        p.net.contributionsPct = COTIS_REF; if (!p.custom) p.agencyVersion = AGENCIES[p.agency].version;
      }
    }
    if (done.length) d.history = (d.history || []).concat({ at: Date.now(), what: 'Cotisations mises à jour (bulletin de novembre 2026)', changes: done }).slice(-100);
    d.rulesV = 10; changed = true;
  }
  // Mise à jour automatique quand les règles d'une agence sont complétées, sauf réglages modifiés par la personne.
  for (const p of d.params) {
    const ag = AGENCIES[p.agency];
    if (ag?.rules && !p.custom && (p.agencyVersion || 0) < ag.version) { applyRules(p, p.agency); changed = true; }
  }
  if (changed) store.save();
}
(async () => { try { if (navigator.storage?.persist) await navigator.storage.persist(); } catch (e) {}
  const recovering = /type=recovery/.test(BOOT_HASH) && /access_token=/.test(BOOT_HASH);
  const lienKo = /(^#|&)error(_code)?=/.test(BOOT_HASH) || /[?&]error(_code)?=/.test(BOOT_SEARCH); // ex. otp_expired : lien expiré ou déjà utilisé
  if (lienKo) { try { history.replaceState(history.state, '', location.pathname); } catch (e) {} }
  captureReferral();
  await refreshConfig();
  setInterval(refreshConfig, 60000);
  await store.init(); migrate(); store.shiftSig = JSON.stringify(D()?.shifts || []);
  if (store.user) { try { S.reg = JSON.parse(localStorage.getItem('mes-heures:reg:' + store.user.id) || 'null'); } catch (e) {} track('open').then(syncRegistry); checkAdmin(); }
  initNav();
  await detectLock(); if (lockWanted() && !recovering && !S.recovery) S.locked = true;
  try { if (S.hide && !localStorage.getItem(PRIV.k + ':vu')) { localStorage.setItem(PRIV.k + ':vu', '1'); setTimeout(() => { if (!['compte', 'oubli', 'lienko', 'newpass', 'verrou'].includes(S.view)) toast('Vos montants salariaux sont masqués. Touchez l\'œil pour les afficher.'); else localStorage.removeItem(PRIV.k + ':vu'); }, 600); } } catch (e) {}
  S.view = lienKo ? 'lienko' : recovering || S.recovery ? 'newpass' : store.data ? 'mois' : 'accueil'; render(); paintLock(); syncBadge(); S.started = true;
  if (S.view === 'newpass') checkNpMfa();
  if (lienKo && store.user) toast('Ce lien ne fonctionne plus : il a expiré ou a déjà servi.', true);
  if (store.user && store.data?.dirty) store.push(); })();
}
