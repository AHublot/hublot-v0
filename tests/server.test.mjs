import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'hublot-'));
process.env.COOKIE_SECURE = '0';
const { createApp } = await import('../server/server.js');
const { openDb, addUser } = await import('../server/lib.js');

const db = openDb(':memory:');
addUser(db, { email: 'chef@base.fr', name: 'Chef', role: 'manager', password: 'motdepasse-solide' });
addUser(db, { email: 'tech@base.fr', name: 'Tech', role: 'tech', password: 'motdepasse-tech1' });
const { server } = createApp({ db, log: { error() {} } });
await new Promise((ok) => server.listen(0, ok));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());

const H = { 'Content-Type': 'application/json', 'X-Hublot': '1' };
const post = (p, body, extra = {}) => fetch(base + p, { method: 'POST', headers: { ...H, ...extra }, body: JSON.stringify(body) });
async function login(email, password) {
  const r = await post('/api/login', { email, password });
  const c = r.headers.get('set-cookie') || '';
  return { r, cookie: c.split(';')[0], raw: c };
}

test('fichiers : l’application est servie, le reste non', async () => {
  const idx = await fetch(base + '/');
  assert.equal(idx.status, 200);
  assert.match(await idx.text(), /Hublot/);
  assert.match(idx.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  for (const p of ['/server/lib.js', '/data/hublot.sqlite', '/tests/core.test.mjs', '/package.json', '/src/../server/lib.js', '/.git/config']) {
    assert.equal((await fetch(base + p)).status, 404, p);
  }
  assert.equal((await fetch(base + '/src/app.js')).status, 200);
});

test('connexion : refus, cookie sûr, déconnexion', async () => {
  assert.equal((await fetch(base + '/api/changes')).status, 401);
  assert.equal((await login('chef@base.fr', 'mauvais')).r.status, 401);
  const ok = await login('CHEF@base.fr', 'motdepasse-solide');
  assert.equal(ok.r.status, 200);
  assert.match(ok.raw, /HttpOnly/);
  assert.match(ok.raw, /SameSite=Strict/);
  const me = await fetch(base + '/api/me', { headers: { cookie: ok.cookie } });
  assert.equal((await me.json()).user.role, 'manager');
  await post('/api/logout', {}, { cookie: ok.cookie });
  assert.equal((await fetch(base + '/api/me', { headers: { cookie: ok.cookie } })).status, 401);
});

test('protection : en-tête obligatoire et même origine', async () => {
  const { cookie } = await login('chef@base.fr', 'motdepasse-solide');
  const noHeader = await fetch(base + '/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: '{}' });
  assert.equal(noHeader.status, 403);
  const otherOrigin = await post('/api/sync', {}, { cookie, Origin: 'https://pirate.example' });
  assert.equal(otherOrigin.status, 403);
});

test('synchronisation : envoi, changements depuis une version, suppression', async () => {
  const { cookie } = await login('chef@base.fr', 'motdepasse-solide');
  const r1 = await post('/api/sync', { meta: { baseName: 'Marin', team: ['Léa'], templates: ['Ranger'], prefs: {} }, boats: [{ id: 'b1', name: 'Aurore' }, { id: 'b2', name: 'Bora' }] }, { cookie });
  const { version: v1 } = await r1.json();
  const all = await (await fetch(base + '/api/changes?since=0', { headers: { cookie } })).json();
  assert.equal(all.boats.length, 2);
  assert.equal(all.meta.baseName, 'Marin');
  const none = await (await fetch(`${base}/api/changes?since=${v1}`, { headers: { cookie } })).json();
  assert.equal(none.boats.length, 0);
  assert.equal(none.meta, null);
  await post('/api/sync', { boats: [{ id: 'b1', name: 'Aurore II' }], deleted: ['b2'] }, { cookie });
  const ch = await (await fetch(`${base}/api/changes?since=${v1}`, { headers: { cookie } })).json();
  assert.deepEqual(ch.boats.map((b) => b.name), ['Aurore II']);
  assert.deepEqual(ch.deleted, ['b2']);
});

test('import d’une sauvegarde : remplace la flotte', async () => {
  const { cookie } = await login('chef@base.fr', 'motdepasse-solide');
  const r = await post('/api/import', { format: 'cap-depart-backup', data: { boats: [{ id: 'x1', name: 'Ondine' }], team: ['Lucas'] } }, { cookie });
  assert.equal(r.status, 200);
  const all = await (await fetch(base + '/api/changes?since=0', { headers: { cookie } })).json();
  assert.deepEqual(all.boats.map((b) => b.name), ['Ondine']);
  assert.deepEqual(all.meta.team, ['Lucas']);
});

test('compte technicien : ne peut pas envoyer de bateaux entiers', async () => {
  const { cookie } = await login('tech@base.fr', 'motdepasse-tech1');
  assert.equal((await fetch(base + '/api/changes?since=0', { headers: { cookie } })).status, 200);
  assert.equal((await post('/api/sync', { boats: [{ id: 'z', name: 'Z' }] }, { cookie })).status, 403);
});

test('changement de mot de passe', async () => {
  const { cookie } = await login('tech@base.fr', 'motdepasse-tech1');
  assert.equal((await post('/api/password', { current: 'faux', next: 'nouveau-mdp-123' }, { cookie })).status, 400);
  assert.equal((await post('/api/password', { current: 'motdepasse-tech1', next: 'court' }, { cookie })).status, 400);
  const ok = await post('/api/password', { current: 'motdepasse-tech1', next: 'nouveau-mdp-123' }, { cookie });
  assert.equal(ok.status, 200);
  assert.equal((await login('tech@base.fr', 'nouveau-mdp-123')).r.status, 200);
});

test('limite de tentatives', async () => {
  for (let i = 0; i < 10; i++) await login('inconnu@base.fr', 'x');
  assert.equal((await login('inconnu@base.fr', 'x')).r.status, 429);
});

test('modifications fusionnées : technicien et manager sur le même bateau', async () => {
  const mgr = (await login('chef@base.fr', 'motdepasse-solide')).cookie;
  // création du compte technicien depuis le site
  const cr = await post('/api/users', { email: 'Marc@base.fr', name: 'Marc', role: 'tech' }, { cookie: mgr });
  assert.equal(cr.status, 200);
  const { password: temp } = await cr.json();
  assert.equal(temp.length, 12);
  // compte provisoire : tout est bloqué sauf le changement de mot de passe
  const t0 = await login('marc@base.fr', temp);
  assert.equal(t0.r.status, 200);
  const blocked = await fetch(base + '/api/changes?since=0', { headers: { cookie: t0.cookie } });
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).code, 'must_change');
  assert.equal((await post('/api/password', { current: temp, next: temp }, { cookie: t0.cookie })).status, 400);
  assert.equal((await post('/api/password', { current: temp, next: 'marc-mot-de-passe' }, { cookie: t0.cookie })).status, 200);
  const tech = (await login('marc@base.fr', 'marc-mot-de-passe')).cookie;
  assert.equal((await (await fetch(base + '/api/me', { headers: { cookie: tech } })).json()).user.mustChange, false);

  await post('/api/sync', { boats: [{ id: 'f1', name: 'Fée', departure: '', hours: null, tasks: [{ id: 'a', title: 'Pont', template: 'Pont', done: false, blocked: false }, { id: 'b', title: 'Pompe', done: false, blocked: false }], maintenance: [{ id: 'm', title: 'Survie', date: '', hours: '', notes: '' }], logs: [], history: [], pendingOnReturn: [] }] }, { cookie: mgr });
  const get = async () => (await (await fetch(base + '/api/boat?id=f1', { headers: { cookie: mgr } })).json()).boat;

  // le technicien coche, ajoute une observation, note un entretien
  const r = await post('/api/sync', { patches: [{ id: 'f1', ops: [
    { op: 'upd', a: 'tasks', key: 'ib', set: { done: true, doneAt: 'x', doneBy: 'Pirate' }, unset: [] },
    { op: 'add', a: 'tasks', key: 'in', item: { id: 'n', title: 'Fuite douche', done: false, blocked: false, addedBy: 'Pirate' } },
    { op: 'upd', a: 'maintenance', key: 'im', set: { date: '2026-11-01' }, unset: [] },
  ] }] }, { cookie: tech });
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).rejected, []);
  // le manager, en même temps, change une date et ajoute une tâche
  await post('/api/sync', { patches: [{ id: 'f1', ops: [
    { op: 'set', k: 'departure', v: '2026-11-07T17:00' },
    { op: 'add', a: 'tasks', key: 'iq', item: { id: 'q', title: 'Voile', done: false, blocked: false } },
  ] }] }, { cookie: mgr });
  const b = await get();
  assert.equal(b.tasks.find((t) => t.id === 'b').done, true);
  assert.equal(b.tasks.find((t) => t.id === 'b').doneBy, 'Marc');
  assert.equal(b.tasks.find((t) => t.id === 'n').addedBy, 'Marc');
  assert.equal(b.tasks.find((t) => t.id === 'q').addedBy, 'Chef');
  assert.equal(b.maintenance[0].by, 'Marc');
  assert.equal(b.departure, '2026-11-07T17:00');

  // ce qu'un technicien n'a pas le droit de faire est refusé, le reste passe
  const bad = await post('/api/sync', { patches: [{ id: 'f1', ops: [
    { op: 'set', k: 'departure', v: '2030-01-01T00:00' },
    { op: 'upd', a: 'tasks', key: 'ib', set: { bill: true }, unset: [] },
    { op: 'del', a: 'tasks', key: 'ia' },
    { op: 'upd', a: 'tasks', key: 'in', set: { blocked: true }, unset: [] },
  ] }] }, { cookie: tech });
  assert.deepEqual((await bad.json()).rejected, ['f1']);
  const b2 = await get();
  assert.equal(b2.departure, '2026-11-07T17:00');
  assert.equal(b2.tasks.find((t) => t.id === 'b').bill, undefined);
  assert.ok(b2.tasks.find((t) => t.id === 'a'), 'tâche habituelle conservée');
  assert.equal(b2.tasks.find((t) => t.id === 'n').blocked, true);

  // bateau disparu : signalé
  const gone = await post('/api/sync', { patches: [{ id: 'inconnu', ops: [{ op: 'set', k: 'name', v: 'x' }] }] }, { cookie: mgr });
  assert.deepEqual((await gone.json()).rejected, ['inconnu']);
  // un technicien n'accède ni à la liste des comptes ni aux réglages communs
  assert.equal((await fetch(base + '/api/users', { headers: { cookie: tech } })).status, 403);
  assert.equal((await post('/api/sync', { meta: { team: [] } }, { cookie: tech })).status, 403);
});

test('comptes : réinitialisation, désactivation, garde-fous', async () => {
  const mgr = (await login('chef@base.fr', 'motdepasse-solide')).cookie;
  const list = async () => (await (await fetch(base + '/api/users', { headers: { cookie: mgr } })).json()).users;
  const marc = (await list()).find((u) => u.email === 'marc@base.fr');
  assert.equal((await post('/api/users', { email: 'marc@base.fr', name: 'Bis', role: 'tech' }, { cookie: mgr })).status, 400);
  const rs = await (await post('/api/users/reset', { id: marc.id }, { cookie: mgr })).json();
  assert.equal((await login('marc@base.fr', 'marc-mot-de-passe')).r.status, 401);
  assert.equal((await login('marc@base.fr', rs.password)).r.status, 200);
  await post('/api/users/update', { id: marc.id, disabled: true }, { cookie: mgr });
  assert.equal((await login('marc@base.fr', rs.password)).r.status, 401);
  const chef = (await list()).find((u) => u.email === 'chef@base.fr');
  const self = await post('/api/users/update', { id: chef.id, disabled: true }, { cookie: mgr });
  assert.equal(self.status, 400);
  assert.equal((await post('/api/users/update', { id: chef.id, role: 'tech' }, { cookie: mgr })).status, 400);
});

test('journal : le serveur note qui a fait quoi ; réservé au manager', async () => {
  const chef = await login('chef@base.fr', 'motdepasse-solide');
  const tech = await login('tech@base.fr', 'nouveau-mdp-123');
  const boat = { id: 'jb1', name: 'Journalier', tasks: [{ id: 't1', title: 'Plein d’eau', template: true, done: false }], pendingOnReturn: [], history: [], logs: [] };
  assert.equal((await post('/api/sync', { boats: [boat] }, { Cookie: chef.cookie })).status, 200);
  const r = await post('/api/sync', { patches: [{ id: 'jb1', ops: [
    { op: 'upd', a: 'tasks', key: 'it1', set: { done: true, doneAt: '2026-11-03T12:00:00Z' }, unset: [] },
    { op: 'add', a: 'tasks', key: 'it2', item: { id: 't2', title: 'Hublot qui fuit' } },
  ] }] }, { Cookie: tech.cookie });
  assert.equal(r.status, 200);
  assert.equal((await fetch(base + '/api/journal', { headers: { ...H, Cookie: tech.cookie } })).status, 403);
  const j = await (await fetch(base + '/api/journal', { headers: { ...H, Cookie: chef.cookie } })).json();
  const mine = j.entries.filter((e) => e.boatId === 'jb1');
  assert.deepEqual(mine.map((e) => [e.name, e.role, e.kind, e.what]).sort(), [['Tech', 'tech', 'added', 'Hublot qui fuit'], ['Tech', 'tech', 'done', 'Plein d’eau']]);
  assert.equal(mine[0].boat, 'Journalier');
});

test('réservations : dates pré-remplies sans écraser une saisie, options utiles, noms seulement', async () => {
  const { compactResa, resaOps, pickOptions, slugsFor, toLocal } = await import('../server/resa.js');
  assert.deepEqual(slugsFor('Isla Madinina'), ['isla-madinina', 'islamadinina']);
  assert.equal(toLocal('2026-11-10T21:00:00.000Z'), '2026-11-10T17:00');
  assert.deepEqual(pickOptions([{ nom: 'Dinghy', quantite: 1 }, { nom: 'Paddle gonflable 1 personne', quantite: 2 }, { nom: 'Barbecue à charbon', quantite: 1 }]).map((o) => `${o.label}×${o.qty}`), ['Paddle×2', 'BBQ×1']);
  const api = { statut: 'en_mer', prochain_depart: { date: '2026-11-10T21:00:00.000Z' }, prochain_retour: { date: '2026-11-10T13:00:00.000Z' },
    sejour_en_cours: { dossier: 'ACM-1', mode: 'bareboat', chef_de_bord: { nom: 'Durand', telephone: '0696', email: 'a@b.c' }, options: [] }, prochain_sejour: null };
  const r = compactResa(api);
  assert.equal(JSON.stringify(r).includes('0696'), false);
  assert.equal(JSON.stringify(r).includes('a@b.c'), false);
  const boat = { inRental: true, departure: '', returnDate: '2026-11-10T08:45', resaDates: {} };
  const ops = resaOps(boat, r);
  const set = Object.fromEntries(ops.map((o) => [o.k, o.v]));
  assert.equal(set.departure, '2026-11-10T17:00');
  assert.equal('returnDate' in set, false); // saisie à la main : gardée
  assert.equal(set.stay.dossier, 'ACM-1'); assert.equal(set.stay.client, 'Durand'); assert.equal(set.stay.skipper, '');
  // options de la prochaine location → observations à cocher, ajoutées au fil de l'eau
  const { optionTaskOps } = await import('../server/resa.js');
  const r2 = compactResa({ ...api, prochain_sejour: { dossier: 'ACM-2', options: [{ nom: 'Stand Up Paddle', quantite: 1 }] } });
  const quay = { inRental: false, tasks: [], pendingOnReturn: [] };
  const add1 = optionTaskOps(quay, r2);
  assert.deepEqual(add1.map((o) => [o.op, o.a, o.item?.title]), [['add', 'tasks', 'Option client : Paddle']]);
  quay.tasks.push(add1[0].item);
  assert.deepEqual(optionTaskOps(quay, r2), []); // rien à refaire
  const r3 = compactResa({ ...api, prochain_sejour: { dossier: 'ACM-2', options: [{ nom: 'Stand Up Paddle', quantite: 1 }, { nom: 'Starlink à bord', quantite: 1 }] } });
  assert.deepEqual(optionTaskOps(quay, r3).map((o) => o.item?.title), ['Option client : Starlink']); // option ajoutée au dernier moment
  const r4 = compactResa({ ...api, prochain_sejour: { dossier: 'ACM-2', options: [] } });
  assert.deepEqual(optionTaskOps(quay, r4).map((o) => o.op), ['del']); // option retirée, pas encore cochée
  // départ déjà effectué à une heure changée à la main : la date suivante des réservations est reprise
  const gone = { inRental: true, departure: '2026-11-01T16:00', lastDeparture: '2026-11-01T16:00', returnDate: '', resaDates: { departure: '2026-11-01T17:00' } };
  assert.equal(Object.fromEntries(resaOps(gone, r).map((o) => [o.k, o.v])).departure, '2026-11-10T17:00');
});

test('réservations v2 : convoyages inter-îles (départ du Marin, location en Guadeloupe, retour au Marin)', async () => {
  const { compactResa, resaOps } = await import('../server/resa.js');
  const M = await import('../src/model.js');
  const Z = (l) => new Date(Date.parse(l + ':00Z') + 4 * 3600e3).toISOString(); // heure de Martinique → UTC
  const LM = 'Le Marin', BDF = 'Marina Bas-du-Fort';
  const conv = (d, db, r, rb, who = 'Jean Convoi') => ({ type: 'convoyage', depart: { date: Z(d), base: db }, retour: { date: Z(r), base: rb }, convoyeur: { nom: who, telephone: '0696', email: 'c@x.y' }, manuel: false, critique: false });
  const loc = (dos, d, db, r, rb, opts = []) => ({ type: 'location', dossier: dos, mode: 'bareboat', depart: { date: Z(d), base: db }, retour: { date: Z(r), base: rb }, chef_de_bord: { nom: 'Martin', telephone: '0696', email: 'a@b.c' }, options: opts });
  const C1 = conv('2026-11-20T08:00', LM, '2026-11-21T09:00', BDF);
  const G = loc('ACM-2026-7001', '2026-11-21T17:00', BDF, '2026-11-28T09:00', BDF, [{ nom: 'Paddle', quantite: 1 }]);
  const C2 = conv('2026-11-28T10:00', BDF, '2026-11-29T09:00', LM);
  const L = loc('ACM-2026-7002', '2026-11-29T17:00', LM, '2026-12-06T09:00', LM);
  const api = (statut, base, depart, retour, cur, next, moves) => ({ statut, base_actuelle: base, prochain_depart: depart, prochain_retour: retour, sejour_en_cours: cur, prochain_sejour: next, prochains_mouvements: moves });
  const boat = { name: 'Yellow Dog', base: 'Martinique', inRental: false, departure: '', returnDate: '', resaDates: {}, tasks: [], pendingOnReturn: [] };
  const apply = (b, d) => { for (const o of resaOps(b, compactResa(d))) if (o.op === 'set') b[o.k] = o.v; return b; };

  // 1. à quai au Marin, convoyage vers la Guadeloupe à venir : départ prévu = convoyage, pastille « Collé » non
  apply(boat, api('a_quai', LM, { ...C1.depart, type: 'convoyage' }, C1.retour, null, G, [C1, G]));
  assert.equal(boat.departure, '2026-11-20T08:00');
  assert.equal(boat.resa.homeDepType, 'convoyage');
  assert.equal(JSON.stringify(boat.resa).includes('0696') || JSON.stringify(boat.resa).includes('c@x.y'), false);
  assert.equal(boat.resa.moves[0].who, 'Jean Convoi');
  assert.equal(M.inMartinique(boat), true);
  // 2. parti (signalé), convoyage en cours vers Bas-du-Fort : « En convoyage », compté en Guadeloupe, pas de retour prévu au Marin
  boat.inRental = true; boat.lastDeparture = boat.departure;
  apply(boat, api('en_mer', null, { ...G.depart, type: 'location' }, C1.retour, null, G, [C1, G]));
  assert.equal(M.boatStatus(boat).label, 'En convoyage');
  assert.equal(M.inMartinique(boat), false);
  assert.equal(boat.returnDate, '');
  // 3. en location en Guadeloupe, convoyage retour prévu : retour prévu = arrivée au Marin, séjour = location de Guadeloupe
  apply(boat, api('en_mer', null, { ...C2.depart, type: 'convoyage' }, G.retour, G, L, [G, C2]));
  assert.equal(M.boatStatus(boat).label, 'En location');
  assert.equal(boat.returnDate, '2026-11-29T09:00');
  assert.equal(boat.stay.dossier, 'ACM-2026-7001');
  // 4. convoyage retour en cours : de nouveau en Martinique, collé (arrivée 9 h, départ 17 h), séjour de Guadeloupe gardé
  apply(boat, api('en_mer', null, { ...L.depart, type: 'location' }, C2.retour, null, L, [C2, L]));
  assert.equal(M.boatStatus(boat).label, 'En convoyage');
  assert.equal(M.inMartinique(boat), true);
  assert.equal(boat.returnDate, '2026-11-29T09:00');
  assert.equal(boat.departure, '2026-11-29T17:00');
  assert.equal(M.isTight(boat), true);
  assert.equal(boat.stay.dossier, 'ACM-2026-7001');
  assert.equal(M.resaMismatch(boat), false);
});

test('options client : rien pour une location au départ de la Guadeloupe (embarquées là-bas)', async () => {
  const { optionTaskOps } = await import('../server/resa.js');
  const next = { dossier: 'ACM-1', depBase: 'Marina Bas-du-Fort', options: [{ key: 'paddle', label: 'Paddle', qty: 2 }] };
  const tortuga = { base: 'Guadeloupe', inRental: false, tasks: [{ id: 'opt-ACM-1-paddle', title: 'Option client : Paddle ×2', opt: 'paddle', dossier: 'ACM-1', done: false }], pendingOnReturn: [] };
  assert.deepEqual(optionTaskOps(tortuga, { next }).map((o) => o.op), ['del']); // l'ancienne est retirée
  const fakarava = { base: 'Martinique', inRental: false, tasks: [], pendingOnReturn: [] };
  assert.deepEqual(optionTaskOps(fakarava, { next }), []);
  assert.equal(optionTaskOps(fakarava, { next: { ...next, depBase: 'Le Marin' } }).length, 1);
});

test('réservations : date du dernier changement de place (pour la base choisie à la main)', async () => {
  const { resaOps: ops } = await import('../server/resa.js');
  const resaOf = (b, r) => ops(b, r).find((o) => o.k === 'resa')?.v;
  const b = { id: 'x', name: 'Fakarava', base: 'Martinique', resa: { status: 'quay', base: 'Marina Bas-du-Fort', placeSince: '2026-11-20T10:00:00.000Z' } };
  // même place : la date ne bouge pas
  assert.equal(resaOf(b, { status: 'quay', base: 'Marina Bas-du-Fort', at: 'x' }).placeSince, '2026-11-20T10:00:00.000Z');
  // nouvelle place : nouvelle date
  const r2 = resaOf(b, { status: 'sea', retBase: 'Le Marin', at: 'y' });
  assert.ok(r2.placeSince > '2026-11-20T10:00:00.000Z');
});

test('départ signalé en retard : les options de la location suivante n’entrent pas dans la préparation en cours', async () => {
  const { compactResa, resaOps, leftUnsignaled } = await import('../server/resa.js');
  const A = await import('../src/actions.js');
  const { emptyState, newBoat } = await import('../src/model.js');
  const s = emptyState(), b = newBoat({ name: 'Coiba', base: 'Martinique' }, s.templates); s.boats.push(b);
  const iso = (h) => new Date(Date.now() + h * 3600e3).toISOString();
  const stayA = { dossier: 'A', depart: { date: iso(-2), base: 'Le Marin' }, retour: { date: iso(7 * 24), base: 'Le Marin' }, chef_de_bord: { nom: 'Durand' }, options: [{ nom: 'Stand Up Paddle', quantite: 1 }, { nom: 'Starlink', quantite: 1 }] };
  const stayB = { dossier: 'B', depart: { date: iso(14 * 24), base: 'Le Marin' }, retour: { date: iso(21 * 24), base: 'Le Marin' }, chef_de_bord: { nom: 'Martin' }, options: [{ nom: 'Kayak', quantite: 1 }] };
  const apply = (d) => { for (const o of resaOps(b, compactResa(d))) { if (o.op === 'set') b[o.k] = o.v; else if (o.op === 'add') b[o.a].push(o.item); else if (o.op === 'del') b[o.a] = b[o.a].filter((t) => `i${t.id}` !== o.key); } };
  // à quai : préparation de A avec ses options
  apply({ statut: 'a_quai', prochain_depart: { date: stayA.depart.date, base: 'Le Marin' }, prochain_sejour: stayA });
  const depA = b.departure;
  assert.deepEqual(b.tasks.filter((t) => t.opt).map((t) => t.dossier), ['A', 'A']);
  // parti, mais pas encore signalé dans Hublot ; les réservations ont basculé sur B
  const atSea = { statut: 'en_mer', prochain_depart: { date: stayB.depart.date, base: 'Le Marin' }, prochain_retour: { date: stayA.retour.date, base: 'Le Marin' }, sejour_en_cours: stayA, prochain_sejour: stayB };
  assert.equal(leftUnsignaled(b, compactResa(atSea)), true);
  apply(atSea);
  assert.equal(b.departure, depA); // le rappel « À signaler » reste
  assert.deepEqual(b.tasks.filter((t) => t.opt).map((t) => t.dossier), ['A', 'A']); // pas de Kayak de B, Starlink de A gardé
  // signalé en retard : la location qui part est A (séjour, retour prévu), les options de A ne passent pas au retour
  A.confirmDeparture(s, b.id);
  assert.equal(b.stay.dossier, 'A'); assert.equal(b.stay.client, 'Durand'); assert.ok(b.returnDate);
  assert.equal(b.pendingOnReturn.some((t) => t.opt), false);
  // actualisation suivante : les options de B vont « à reprendre au retour »
  apply(atSea);
  assert.deepEqual(b.pendingOnReturn.filter((t) => t.opt).map((t) => `${t.dossier}:${t.title}`), ['B:Option client : Kayak']);
});
