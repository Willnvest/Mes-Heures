// Banc local de la fonction « restauration » : vrai dépôt Git (copie du dépôt), faux GitHub (API Git Data
// implémentée avec la plomberie git), faux Supabase (contrôle admin + journal), faux site (fichiers de main).
// Lancement : node --experimental-strip-types serveur/fonctions/restauration/restauration-test.mjs   (depuis la racine du projet)
// Données entièrement fictives (faux jetons, faux comptes) ; aucun secret.
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';

const ROOT = process.cwd();
const BARE = '/tmp/gh-mock.git';
fs.rmSync(BARE, { recursive: true, force: true });
execFileSync('git', ['clone', '--bare', '-q', ROOT, BARE]);
const git = (...a) => execFileSync('git', ['--git-dir', BARE, ...a], { encoding: 'utf8', maxBuffer: 1 << 26 }).trim();
// « Version de test différente » : un commit v99-test au-dessus de la v24, qui change l'application ET le centre admin.
const STABLE = '9affc950c27daa75a26e8960675e27e58c724cdb';
const wt = '/tmp/gh-wt'; fs.rmSync(wt, { recursive: true, force: true });
execFileSync('git', ['clone', '-q', BARE, wt]);
execFileSync('git', ['-C', wt, 'checkout', '-q', '-B', 'main', STABLE]);
fs.writeFileSync(`${wt}/sw.js`, fs.readFileSync(`${wt}/sw.js`, 'utf8').replace("mes-heures-v24", 'mes-heures-v99-test'));
fs.writeFileSync(`${wt}/index.html`, fs.readFileSync(`${wt}/index.html`, 'utf8').replace("2026.12.15-v24", '2099.01.01-v99-test'));
fs.writeFileSync(`${wt}/admin/index.html`, fs.readFileSync(`${wt}/admin/index.html`, 'utf8') + '\n<!-- admin v99 avec bouton de restauration -->\n');
fs.writeFileSync(`${wt}/CNAME`, 'mesheures.willnvest.fr');
// Depuis la v26 publiée (2eb8e58), le centre d'administration charge ../vendor/supabase.js : vendor/ doit survivre.
fs.mkdirSync(`${wt}/vendor`, { recursive: true }); fs.writeFileSync(`${wt}/vendor/supabase.js`, '/* bibliothèque v26 */');
execFileSync('git', ['-C', wt, 'add', 'CNAME', 'vendor']);
execFileSync('git', ['-C', wt, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'v99-test']);
execFileSync('git', ['-C', wt, 'push', '-q', '-f', 'origin', 'main']);
const testHead = git('rev-parse', 'main');

const log = []; let ghCalls = []; let pushAllowed = true; let whoami = { admin: true, mfa: true };
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const body = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => r(b ? JSON.parse(b) : null)); });
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); const p = u.pathname; const b = await body(req);
  // ---- faux GitHub ----
  let m;
  if (p.startsWith('/gh/')) {
    ghCalls.push(req.method + ' ' + p);
    if (req.headers.authorization !== 'Bearer jeton-test') return send(res, 401, {});
    const q = p.slice(3);
    if ((m = q.match(/^\/repos\/[^/]+\/[^/]+$/))) return send(res, 200, { permissions: { push: pushAllowed } });
    if ((m = q.match(/\/git\/ref\/heads\/(.+)$/)) && req.method === 'GET') return send(res, 200, { object: { sha: git('rev-parse', `refs/heads/${m[1]}`) } });
    if ((m = q.match(/\/git\/refs\/heads\/(.+)$/)) && req.method === 'PATCH') {
      const cur = git('rev-parse', `refs/heads/${m[1]}`);
      try { git('merge-base', '--is-ancestor', cur, b.sha); } catch { return send(res, 422, { message: 'not fast forward' }); }
      git('update-ref', `refs/heads/${m[1]}`, b.sha, cur); return send(res, 200, { object: { sha: b.sha } });
    }
    if ((m = q.match(/\/git\/commits\/([0-9a-f]{40})$/))) {
      try { git('cat-file', '-e', `${m[1]}^{commit}`); } catch { return send(res, 404, {}); }
      return send(res, 200, { sha: m[1], tree: { sha: git('rev-parse', `${m[1]}^{tree}`) }, message: git('log', '-1', '--format=%B', m[1]), committer: { date: git('log', '-1', '--format=%cI', m[1]) } });
    }
    if (q.endsWith('/git/commits') && req.method === 'POST') {
      const sha = execFileSync('git', ['--git-dir', BARE, '-c', 'user.name=api', '-c', 'user.email=api@x', 'commit-tree', b.tree, ...b.parents.flatMap((x) => ['-p', x]), '-m', b.message], { encoding: 'utf8' }).trim();
      return send(res, 201, { sha });
    }
    if ((m = q.match(/\/git\/trees\/([0-9a-f]{40})$/))) {
      const tree = git('ls-tree', m[1]).split('\n').map((l) => { const [meta, path] = l.split('\t'); const [mode, type, sha] = meta.split(' '); return { path, mode, type, sha }; });
      return send(res, 200, { sha: m[1], tree, truncated: false });
    }
    if (q.endsWith('/git/trees') && req.method === 'POST') {
      const input = b.tree.map((e) => `${e.mode} ${e.type} ${e.sha}\t${e.path}`).join('\n') + '\n';
      const sha = execFileSync('git', ['--git-dir', BARE, 'mktree'], { input, encoding: 'utf8' }).trim();
      return send(res, 201, { sha });
    }
    return send(res, 404, { message: 'route inconnue ' + q });
  }
  // ---- faux Supabase ----
  if (p === '/sb/rest/v1/rpc/admin_whoami') return req.headers.authorization === 'Bearer ' + JWT_OK || req.headers.authorization === 'Bearer ' + JWT_AAL1 ? send(res, 200, whoami) : send(res, 401, { message: 'JWT' });
  if (p === '/sb/rest/v1/admin_log') { if (req.headers.apikey !== 'sb_secret_test' || req.headers.authorization) return send(res, 401, {}); log.push(b); res.writeHead(201); return res.end(); }
  // ---- faux site GitHub Pages : sert le contenu de main ----
  if (p.startsWith('/site/')) { const f = p.slice(6) || 'index.html'; try { res.writeHead(200); return res.end(git('show', `main:${f}`)); } catch { res.writeHead(404); return res.end(); } }
  send(res, 404, {});
});
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const JWT_OK = `x.${b64({ sub: 'admin-1', email: 'admin@test.fr', aal: 'aal2' })}.sig`;
const JWT_AAL1 = `x.${b64({ sub: 'admin-1', email: 'admin@test.fr', aal: 'aal1' })}.sig`;
await new Promise((r) => server.listen(8790, r));
const env = { GITHUB_API: 'http://127.0.0.1:8790/gh', GITHUB_TOKEN: 'jeton-test', SUPABASE_URL: 'http://127.0.0.1:8790/sb', SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: 'sb_publishable_test' }), SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_secret_test' }) };
let handler;
globalThis.Deno = { env: { get: (k) => env[k] }, serve: (h) => { handler = h; } };
// La fonction cible GitHub Pages : on redirige ses adresses de site vers le faux site.
const realFetch = globalThis.fetch;
globalThis.fetch = (url, init) => realFetch(String(url).replace(/^https:\/\/(willnvest\.github\.io\/[^/]+|mesheures\.willnvest\.fr)\//, 'http://127.0.0.1:8790/site/'), init);
await import(ROOT + '/serveur/fonctions/restauration/index.ts');
const call = async (jwt, payload, origin) => { const r = await handler(new Request('http://f/', { method: 'POST', headers: { ...(jwt ? { Authorization: 'Bearer ' + jwt } : {}), ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify(payload) })); return { status: r.status, body: await r.json(), acao: r.headers.get('Access-Control-Allow-Origin') }; };

let ok = 0, ko = 0; const check = (name, cond, extra) => { cond ? ok++ : ko++; console.log(`${cond ? '✔' : '✘'} ${name}${cond ? '' : ' — ' + JSON.stringify(extra)}`); };
let r;
r = await call(null, { action: 'etat' }); check('sans connexion : refusé (403)', r.status === 403, r);
r = await call(null, { action: 'etat' }, 'https://mesheures.willnvest.fr'); check('CORS : nouveau domaine autorisé', r.acao === 'https://mesheures.willnvest.fr', r.acao);
r = await call(null, { action: 'etat' }, 'https://willnvest.github.io'); check('CORS : ancienne adresse autorisée', r.acao === 'https://willnvest.github.io', r.acao);
r = await call(null, { action: 'etat' }, 'https://pirate.example'); check('CORS : autre site non autorisé', r.acao !== 'https://pirate.example', r.acao);
r = await call(JWT_AAL1, { action: 'etat' }); check('sans double authentification (aal1) : consultation de l\'état permise', r.status === 200, r);
r = await call(JWT_AAL1, { action: 'restaurer', confirmation: 'RESTAURER' }); check('sans double authentification (aal1) : restauration refusée', r.status === 403 && r.body.erreur === 'MFA_REQUISE' && git('rev-parse', 'main') === testHead, r);
whoami = { admin: false, mfa: true }; r = await call(JWT_OK, { action: 'restaurer', confirmation: 'RESTAURER' }); check('non administrateur : refusé, aucune écriture', r.status === 403 && git('rev-parse', 'main') === testHead && !ghCalls.some((c) => c.startsWith('POST')), r);
whoami = { admin: true, mfa: true };
r = await call(JWT_OK, { action: 'etat' });
check('état : version publiée = version de test', r.status === 200 && r.body.publiee.cache === 'mes-heures-v99-test' && r.body.publiee.commit === testHead && r.body.publiee.estStable === false, r.body);
check('état : sauvegarde intègre, mécanisme disponible', r.body.integrite === 'ok' && r.body.mecanisme === 'disponible' && r.body.stable.commit === STABLE, r.body);
r = await call(JWT_OK, { action: 'restaurer' }); check('sans confirmation : refusé (400), rien publié', r.status === 400 && git('rev-parse', 'main') === testHead, r);
r = await call(JWT_OK, { action: 'restaurer', confirmation: 'RESTAURER' });
check('restauration publiée', r.status === 200 && r.body.resultat === 'publiee' && r.body.precedent === testHead && r.body.journal === true, r.body);
const newHead = git('rev-parse', 'main');
check('historique conservé (le commit de test reste parent)', git('rev-parse', `${newHead}^`) === testHead);
const diffApp = git('diff', '--name-only', STABLE, newHead).split('\n').filter(Boolean);
check('code de l\'application identique à la v24 (seuls admin/, vendor/ et CNAME diffèrent)', diffApp.length === 3 && diffApp.includes('admin/index.html') && diffApp.includes('CNAME') && diffApp.includes('vendor/supabase.js'), diffApp);
check('bibliothèques du centre (vendor/) conservées : le centre reste utilisable après restauration', git('show', 'main:vendor/supabase.js').includes('bibliothèque v26'));
check('nom de domaine (CNAME) conservé par la restauration', git('show', 'main:CNAME') === 'mesheures.willnvest.fr');
check('centre d\'administration conservé (bouton toujours là)', git('show', 'main:admin/index.html').includes('admin v99 avec bouton'));
r = await call(JWT_OK, { action: 'etat' });
check('version servie après restauration = v24 (CACHE et APP_VERSION)', r.body.publiee.cache === 'mes-heures-v24' && r.body.publiee.version === '2026.12.15-v24' && r.body.publiee.estStable === true, r.body.publiee);
check('journal : 1 ligne restauration_version avec admin et commits', log.length === 1 && log[0].action === 'restauration_version' && log[0].admin_id === 'admin-1' && log[0].details.resultat === 'publiee' && log[0].details.de === testHead.slice(0, 12), log);
r = await call(JWT_OK, { action: 'restaurer', confirmation: 'RESTAURER' });
check('idempotent : 2e restauration = déjà en place, aucun nouveau commit', r.body.resultat === 'deja_en_place' && git('rev-parse', 'main') === newHead && log.length === 2, r.body);
// Sauvegarde altérée : on simule un commit stable absent.
const STABLE_TREE = git('rev-parse', `${STABLE}^{tree}`);
check('empreinte de l\'arbre stable conforme à la constante', STABLE_TREE === 'b2ce012c496bca7b25afda1bb8c3fd5049eaebee');
pushAllowed = false; r = await call(JWT_OK, { action: 'etat' }); check('jeton sans droit d\'écriture : mécanisme signalé indisponible', r.body.mecanisme === 'droits_insuffisants', r.body); pushAllowed = true;
env.GITHUB_TOKEN = ''; r = await call(JWT_OK, { action: 'etat' }); check('jeton absent : signalé', r.body.mecanisme === 'jeton_absent', r.body);
r = await call(JWT_OK, { action: 'restaurer', confirmation: 'RESTAURER' }); check('jeton absent : restauration refusée sans rien publier', r.status === 502 && r.body.erreur === 'JETON_ABSENT' && git('rev-parse', 'main') === newHead, r.body);
env.GITHUB_TOKEN = 'jeton-test';
// Branche avancée entre-temps par quelqu'un d'autre : la mise à jour non « fast-forward » est refusée.
check('aucun secret dans la réponse', !JSON.stringify(r.body).includes('jeton-test') && !JSON.stringify(log).includes('sb_secret_test'));
server.close();
console.log(`${ok} réussis, ${ko} échoués`);
process.exit(ko ? 1 : 0);
