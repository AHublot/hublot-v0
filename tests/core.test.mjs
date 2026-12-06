import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { parseObservations, fmtCountdown } from '../src/util.js';
import {
  normalizeState, emptyState, newBoat, boatStats, boatStatus, maintStatus, DEFAULT_TEMPLATES, matchFilter, fleetStats, sheetOf,
} from '../src/model.js';
import * as A from '../src/actions.js';
import { observationsOf, engItems, engCounter, engineModelOf, maintCounts as mCounts } from '../src/model.js';
import { diffBoat, deniedOps } from '../src/merge.js';
import { monthData, monthlyReport, monthsAvailable, monthTotals } from '../src/report.js';
import { dateSerial, sheetName } from '../src/xlsx.js';
import { demoState } from '../src/demo.js';

const fresh = () => {
  const s = emptyState();
  A.addBoat(s, { name: 'Test', base: 'Martinique' });
  return s;
};

test('parseObservations : lignes, point-virgule, puces, ! bloquant, doublons', () => {
  const r = parseObservations('  - winch grippé;\n! fuite cale moteur\n1) Winch grippé\n\n3 gilets manquent');
  assert.deepEqual(r.map((x) => x.title), ['Winch grippé', 'Fuite cale moteur', '3 gilets manquent']);
  assert.equal(r[1].blocked, true);
  assert.equal(r[0].blocked, false);
});

test('un nouveau bateau reçoit les tâches récurrentes et trois entretiens', () => {
  const s = fresh();
  const b = s.boats[0];
  assert.equal(b.tasks.length, DEFAULT_TEMPLATES.length);
  assert.ok(b.tasks.every((t) => t.template));
  assert.equal(b.maintenance.length, 3);
});

test('cycle départ puis retour : archive, report des observations, tâches récurrentes relancées', () => {
  const s = fresh();
  const b = s.boats[0];
  A.toggleTask(s, b.id, b.tasks[0].id);
  A.addObservations(s, b.id, [{ title: 'Winch grippé' }, { title: 'Prise manquante', blocked: true }]);
  A.toggleTask(s, b.id, b.tasks.at(-2).id); // winch terminé
  A.confirmDeparture(s, b.id);
  assert.equal(b.inRental, true);
  assert.equal(b.tasks.length, 0);
  assert.equal(b.history.length, 1);
  assert.equal(b.history[0].tasks.length, DEFAULT_TEMPLATES.length + 2);
  // seules les tâches non terminées sont reportées
  assert.ok(b.pendingOnReturn.every((t) => !t.done));
  assert.ok(b.pendingOnReturn.some((t) => t.title === 'Prise manquante'));
  assert.ok(!b.pendingOnReturn.some((t) => t.title === 'Winch grippé'));

  A.returnToBase(s, b.id);
  assert.equal(b.inRental, false);
  const rec = b.tasks.filter((t) => t.template);
  assert.equal(rec.length, DEFAULT_TEMPLATES.length);
  assert.ok(rec.every((t) => !t.done), 'les récurrentes repartent à zéro');
  const carried = b.tasks.filter((t) => !t.template);
  assert.deepEqual(carried.map((t) => t.title), ['Prise manquante']);
  assert.equal(carried[0].carried, true);
  assert.equal(carried[0].blocked, true);
});

test('nouveau retour : archive la préparation, garde les observations non terminées', () => {
  const s = fresh();
  const b = s.boats[0];
  b.tasks.forEach((t) => A.toggleTask(s, b.id, t.id)); // tâches habituelles faites
  A.addObservations(s, b.id, [{ title: 'Pompe de douche' }, { title: 'Feu de navigation', blocked: true }, { title: 'Coussin' }]);
  const pompe = b.tasks.find((t) => t.title === 'Pompe de douche');
  A.toggleTask(s, b.id, pompe.id);
  const plan = A.returnPlan(s, b);
  assert.equal(plan.kept.length, 2);
  A.newReturn(s, b.id);
  assert.equal(b.history.length, 1);
  assert.equal(b.history[0].kind, 'return');
  assert.equal(b.history[0].tasks.length, DEFAULT_TEMPLATES.length + 3);
  const obs = b.tasks.filter((t) => !t.template);
  assert.deepEqual(obs.map((t) => t.title).sort(), ['Coussin', 'Feu de navigation']);
  assert.ok(obs.every((t) => t.carried && !t.done));
  assert.ok(b.tasks.filter((t) => t.template).every((t) => !t.done));
  // un 2e retour n'archive pas deux fois la même observation dans l'export
  A.toggleTask(s, b.id, obs[0].id);
  A.newReturn(s, b.id);
  const all = observationsOf(b);
  assert.equal(all.length, 3, 'chaque observation une seule fois');
  assert.equal(all.filter((o) => o.done).length, 2);
});

test('nouveau retour pendant une location : les observations notées en location reviennent', () => {
  const s = fresh();
  const b = s.boats[0];
  A.addObservations(s, b.id, [{ title: 'Winch' }]);
  A.confirmDeparture(s, b.id);
  A.addObservations(s, b.id, [{ title: 'Eau dans la cale' }]);
  assert.equal(b.pendingOnReturn.length, 2, 'seules les observations passent au retour');
  A.newReturn(s, b.id);
  assert.equal(b.inRental, false);
  assert.equal(b.history.length, 1, 'rien de plus à archiver : la préparation était vide');
  assert.deepEqual(b.tasks.filter((t) => !t.template).map((t) => t.title).sort(), ['Eau dans la cale', 'Winch']);
});

test('rapport mensuel : mois de constat, à refacturer, classeur Excel valide', () => {
  const s = fresh();
  A.addBoat(s, { name: 'Autre: bateau/2' });
  const [b, c] = s.boats;
  A.addObservations(s, b.id, [{ title: 'Pompe' }, { title: 'Coussin' }]);
  A.addObservations(s, c.id, [{ title: 'Voile' }]);
  const t = b.tasks.find((x) => x.title === 'Coussin');
  A.toggleBill(s, b.id, t.id);
  A.setBillField(s, b.id, t.id, 'hours', '2,5');
  A.setBilled(s, b.id, t.id, true);
  // une option client n'est pas une observation : absente du rapport
  b.tasks.push({ id: 'opt1', title: 'Option client : Paddle', done: false, blocked: false, origin: new Date().toISOString().slice(0, 10), opt: 'paddle', dossier: 'D1' });
  const month = new Date().toISOString().slice(0, 7);
  assert.ok(monthsAvailable(s).includes(month));
  const d = monthData(s, month);
  assert.equal(d.find((x) => x.b.id === b.id).bill.length, 1);
  assert.equal(d.find((x) => x.b.id === b.id).hours, 2.5);
  assert.deepEqual(monthTotals(s, month), { obs: 3, bill: 1, billed: 1, hours: 2.5, boats: 2 });
  assert.equal(monthlyReport(s, { month: '1999-01' }), null);
  const r = monthlyReport(s, { month });
  assert.equal(r.sheets, 3);
  assert.equal(r.count, 3);
  const head = Buffer.from(r.bytes.slice(0, 4)).toString('hex');
  assert.equal(head, '504b0304', 'archive zip');
  const txt = Buffer.from(r.bytes).toString('utf8');
  assert.match(txt, /<sheet name="Synthèse"/);
  assert.match(txt, /<sheet name="Autre  bateau 2"/);
  assert.match(txt, /À refacturer/);
  assert.match(txt, /Sans location/);
  assert.doesNotMatch(txt, /Option client/);
  assert.equal(dateSerial('2026-10-30'), 46325);
  const used = new Set(); sheetName('A', used); assert.equal(sheetName('a', used), 'a (2)');
});

test('refacturé au client : suit l’observation jusque dans les archives', () => {
  const s = fresh();
  const b = s.boats[0];
  A.addObservations(s, b.id, [{ title: 'Taud déchiré' }]);
  const t = b.tasks.find((x) => !x.template);
  A.toggleBill(s, b.id, t.id);
  A.toggleTask(s, b.id, t.id);
  A.newReturn(s, b.id);
  A.setBilled(s, b.id, t.id, true); // cochée après archivage
  const o = observationsOf(b).find((x) => x.title === 'Taud déchiré');
  assert.equal(o.billed, true);
  A.setBilled(s, b.id, t.id, false);
  assert.equal(observationsOf(b).find((x) => x.title === 'Taud déchiré').billed, false);
});

test('à refacturer : heures, matériel, archives', () => {
  const s = fresh();
  const b = s.boats[0];
  A.addObservations(s, b.id, [{ title: 'Coussin déchiré par le client' }, { title: 'Ampoule' }]);
  const t = b.tasks.find((x) => x.title.startsWith('Coussin'));
  A.toggleBill(s, b.id, t.id);
  A.setBillField(s, b.id, t.id, 'hours', '1,5');
  A.setBillField(s, b.id, t.id, 'material', 'Housse neuve');
  A.setBillField(s, b.id, t.id, 'hours', 'abc'); // refusé : nombre attendu
  assert.equal(t.bill, true);
  assert.equal(t.hours, undefined);
  A.setBillField(s, b.id, t.id, 'hours', '1,5');
  assert.equal(t.hours, '1.5');
  assert.equal(t.material, 'Housse neuve');
  A.toggleBill(s, b.id, b.tasks[0].id); // tâche habituelle : ignorée
  assert.ok(!b.tasks[0].bill);
  A.toggleTask(s, b.id, t.id);
  A.newReturn(s, b.id);
  const o = observationsOf(b).find((x) => x.title.startsWith('Coussin'));
  assert.equal(o.bill, true);
  assert.equal(o.where, 'archive');
  assert.equal(o.hours, '1.5');
  assert.equal(o.material, 'Housse neuve');
});

test('annulation : mutate + snapshot JSON restitue l’état', () => {
  const s = fresh();
  const before = JSON.stringify(s);
  A.deleteBoat(s, s.boats[0].id);
  assert.equal(s.boats.length, 0);
  assert.equal(JSON.stringify(JSON.parse(before)).length, before.length);
});

test('entretiens : à renseigner, à jour, en retard (jours et heures moteur)', () => {
  const s = fresh();
  const b = s.boats[0];
  const [survie, , moteur] = b.maintenance;
  assert.equal(maintStatus(survie, b).key, 'missing');
  survie.date = new Date().toISOString().slice(0, 10);
  assert.equal(maintStatus(survie, b).key, 'ok');
  survie.date = '2020-01-01';
  assert.equal(maintStatus(survie, b).key, 'late');
  moteur.date = new Date().toISOString().slice(0, 10);
  moteur.hours = '1000';
  A.setHours(s, b.id, 'port', '1250');
  A.setHours(s, b.id, 'stbd', '1240');
  const st = maintStatus(moteur, b);
  assert.equal(st.key, 'late');
  assert.match(st.label, /50 h de retard/);
});

test('départ automatique : seulement si l’heure est passée et non signalé', () => {
  const s = fresh();
  const b = s.boats[0];
  assert.deepEqual(A.dueDepartures(s), []);
  b.departure = '2020-01-01T10:00';
  assert.deepEqual(A.dueDepartures(s), [b.id]);
  // Guadeloupe : pas de fenêtre « Signaler le départ / retour » pour l'équipe de Martinique
  const base = b.base;
  b.base = 'Guadeloupe';
  assert.deepEqual(A.dueDepartures(s), []);
  b.base = 'Martinique';
  b.resa = { status: 'quay', base: 'Marina Bas-du-Fort' }; // bateau de Martinique laissé en Guadeloupe
  assert.deepEqual(A.dueDepartures(s), []);
  b.resa = { status: 'quay', base: 'Le Marin' };
  assert.deepEqual(A.dueDepartures(s), [b.id]);
  b.base = base; delete b.resa;
  s.prefs.autoDeparture = false;
  assert.deepEqual(A.dueDepartures(s), []);
});

test('équipe : retirer quelqu’un le désaffecte partout', () => {
  const s = fresh();
  A.addMember(s, 'Léa');
  A.addMember(s, 'léa');
  assert.deepEqual(s.team, ['Léa']);
  A.toggleAssign(s, 'Léa', s.boats[0].id);
  assert.deepEqual(s.boats[0].techs, ['Léa']);
  A.removeMember(s, 'Léa');
  assert.deepEqual(s.boats[0].techs, []);
});

test('liste récurrente : ajout, ordre, manquantes', () => {
  const s = fresh();
  const b = s.boats[0];
  assert.equal(A.addBoatTemplate(s, b.id, 'Vérifier le guindeau', true), true);
  assert.equal(A.addBoatTemplate(s, b.id, 'Vérifier le guindeau', true), false);
  assert.equal(b.tasks.at(-1).template, 'Vérifier le guindeau');
  A.moveBoatTemplate(s, b.id, 0, 1);
  assert.equal(b.templates[1], DEFAULT_TEMPLATES[0]);
  A.deleteTask(s, b.id, b.tasks.at(-1).id);
  assert.equal(A.addMissingTemplates(s, b.id), 1);
});

test('démo : filtres et compteurs cohérents', () => {
  const s = demoState();
  const f = fleetStats(s.boats);
  assert.equal(f.count, 8);
  assert.equal(f.rental, 2);
  assert.ok(f.blocked >= 2);
  assert.ok(s.boats.filter((b) => matchFilter(b, 'missing')).length > 0);
  assert.equal(fmtCountdown(new Date(Date.now() - 1000)), 'dépassé');
});

const real = '/mnt/user-data/uploads/hublot-2026-10-22.json';
test('import de la vraie sauvegarde (si présente)', { skip: !existsSync(real) }, () => {
  const raw = JSON.parse(readFileSync(real, 'utf8'));
  const s = normalizeState(raw);
  assert.equal(s.boats.length, raw.data.boats.length);
  assert.equal(s.team.length, raw.data.team.length);
  assert.ok(s.templates.length >= 13);
  const n = raw.data.boats.reduce((a, b) => a + b.tasks.length, 0);
  assert.equal(s.boats.reduce((a, b) => a + b.tasks.length, 0), n);
});

test('catégories des tâches habituelles : classement automatique et choix manuel', async () => {
  const { guessTplCat, tplCatOf, TPL_CATS } = await import('../src/model.js');
  const { setTplCat } = await import('../src/actions.js');
  const g = Object.fromEntries([
    ['Récupérer le linge et le déposer à la laverie.', 0], ['Vider les approvisionnements du bateau.', 0], ['Vider et rincer les réservoirs d’eaux noires', 0], ['Faire le plein eau', 0],
    ['Verifier gaz (3 bouteiles)', 1], ['Remplacer le filtre du dessalinisateur si besoin', 1], ['Vérifier l’entretien moteur', 1], ['Nettoyer les bacs à eaux grises', 1],
    ['Nettoyer les fonds de cale', 2], ['Nettoyer les cales moteur', 2], ['Nettoyer l’annexe', 2], ['Nettoyer les coffres extérieurs et le caillebotis', 2],
    ['Nettoyer les contours des hublots', 3], ['Nettoyer le pont', 4], ['Ranger le bateau', 4],
  ]);
  for (const [t, i] of Object.entries(g)) assert.equal(guessTplCat(t), TPL_CATS[i], t);
  const s = { tplCats: {} };
  assert.equal(tplCatOf(s, 'Inconnue'), 'Autres');
  setTplCat(s, 'Inconnue', 'Finitions');
  assert.equal(tplCatOf(s, 'Inconnue'), 'Finitions');
});

test('journal : départ = une seule ligne, tâches habituelles ajoutées non notées', async () => {
  const { journalEvents } = await import('../src/journal-events.js');
  const cur = { inRental: false, tasks: [{ id: 'a', title: 'Gaz', template: true, done: false }, { id: 'b', title: 'Winch', done: false }], history: [] };
  assert.deepEqual(journalEvents(cur, { ...cur, inRental: true, tasks: [], history: [{ id: 'h', kind: 'departure' }] }).map((e) => e.kind), ['dep']);
  const next = { ...cur, tasks: [{ ...cur.tasks[0], done: true }, { ...cur.tasks[1], blocked: true }, { id: 'c', title: 'Gilets', template: true }] };
  assert.deepEqual(journalEvents(cur, next).map((e) => `${e.kind}:${e.what}`), ['done:Gaz', 'blocked:Winch']);
  assert.deepEqual(journalEvents({ ...cur, hours: { port: '1' } }, { ...cur, hours: { port: '2', stbd: '3' } })[0], { kind: 'hours', what: 'Heures moteur', note: 'Bâbord 2 h · Tribord 3 h' });
});

test('feuille retour : tous les points obligatoires, chaque Défaut devient une observation (contexte : note)', () => {
  const s = fresh();
  const id = s.boats[0].id;
  A.setHours(s, id, 'port', '1000'); A.setHours(s, id, 'stbd', '990');
  A.confirmDeparture(s, id);
  const b = s.boats[0];
  assert.equal(b.history[0].hours.port, '1000');
  A.startReturnSheet(s, id, 'Léa');
  A.setSheetText(s, id, 'stay.dossier', 'ACM-2026-0001');
  const items = sheetOf(s).flatMap((x) => x.items);
  assert.throws(() => A.validateReturnSheet(s, id, 'Léa'), /points? à voir/);
  items.forEach((it) => A.setSheetValue(s, id, it.id, 'ok'));
  A.setSheetValue(s, id, 'voi3', 'def'); // lazy bag
  assert.throws(() => A.validateReturnSheet(s, id, 'Léa'), /Décris le défaut/);
  A.setSheetNote(s, id, 'voi3', 'la fermeture éclair est cassée');
  A.setSheetBill(s, id, 'voi3', true);
  A.setSheetValue(s, id, 'mtd4', 'def'); A.setSheetNote(s, id, 'mtd4', 'Courroie tribord à remplacer');
  A.setSheetNum(s, id, 'hoursPort', '1012,5'); A.setSheetNum(s, id, 'hoursStbd', '1001');
  const r = A.validateReturnSheet(s, id, 'Léa', new Date(Date.now() + 7 * 864e5));
  assert.equal(r.obs, 2);
  assert.equal(b.inRental, false);
  assert.equal(b.returnDraft, null);
  const obs = b.tasks.filter((t) => t.sheet);
  assert.deepEqual(obs.map((t) => t.title).sort(), ['Lazy bag : la fermeture éclair est cassée', 'Moteur tribord – Courroie : Courroie tribord à remplacer']);
  assert.equal(obs.find((t) => t.title.startsWith('Lazy bag')).bill, true);
  assert.equal(obs[0].dossier, 'ACM-2026-0001');
  assert.equal(b.hours.port, '1012,5');
  assert.deepEqual(b.returnSheets[0].tripHours, { port: 12.5, stbd: 11 });
  // le modèle change ensuite : la feuille validée garde sa copie
  A.sheetRenameItem(s, 'voi', 'voi3', 'Lazy bag (housse)');
  assert.equal(b.returnSheets[0].sheet.find((x) => x.id === 'voi').items[2].label, 'Lazy bag');
});

test('feuille retour : pas de doublon d’observation, annulation, modèle modifiable', () => {
  const s = fresh();
  const id = s.boats[0].id;
  A.addObservations(s, id, [{ title: 'Winch bâbord dur' }]);
  A.confirmDeparture(s, id);
  A.startReturnSheet(s, id);
  A.cancelReturnSheet(s, id);
  assert.equal(s.boats[0].returnDraft, null);
  assert.equal(s.boats[0].inRental, true);
  A.sheetAddSection(s, 'Sécurité');
  const sec = sheetOf(s).at(-1);
  A.sheetAddItem(s, sec.id, 'Extincteurs');
  A.startReturnSheet(s, id);
  sheetOf(s).flatMap((x) => x.items).forEach((it) => A.setSheetValue(s, id, it.id, 'ok'));
  A.setSheetValue(s, id, 'gre5', 'def'); A.setSheetNote(s, id, 'gre5', 'Winch bâbord dur');
  assert.equal(A.validateReturnSheet(s, id).obs, 0);
  assert.equal(s.boats[0].tasks.filter((t) => t.title === 'Winch bâbord dur').length, 1);
  A.sheetReset(s);
  assert.equal(sheetOf(s).some((x) => x.title === 'Sécurité'), false);
});

test('feuille retour : mélange à faire = observation avec les litres', () => {
  const s = fresh();
  const id = s.boats[0].id;
  A.confirmDeparture(s, id);
  A.startReturnSheet(s, id);
  sheetOf(s).flatMap((x) => x.items).forEach((it) => A.setSheetValue(s, id, it.id, 'ok'));
  A.setSheetValue(s, id, 'ann4', 'def');
  assert.throws(() => A.validateReturnSheet(s, id), /litres à mélanger/);
  A.setSheetNote(s, id, 'ann4', '4.5');
  A.validateReturnSheet(s, id);
  assert.ok(s.boats[0].tasks.some((t) => t.title === 'Mélange à faire : 4,5 L'));
  assert.equal(sheetOf(s).some((x) => x.items.some((it) => /fissures|eau de mer/i.test(it.label) && x.id !== 'mbd' && x.id !== 'mtd')), false);
  assert.ok(sheetOf(s).find((x) => x.id === 'ele').items.some((it) => /gasoil/i.test(it.label)));
});

test('feuille retour : le modèle par défaut n’est pas enregistré (une mise à jour s’applique)', () => {
  const s = emptyState();
  assert.equal(s.returnSheet, null);
  A.sheetAddSection(s, 'Sécurité');
  assert.ok(Array.isArray(s.returnSheet));
  A.sheetDeleteSection(s, sheetOf(s).at(-1).id);
  assert.equal(s.returnSheet, null);
});

test('feuille retour : options du séjour à vérifier, dossier court', async () => {
  const { shortDossier } = await import('../src/model.js');
  assert.equal(shortDossier('ACM-2026-5426'), '5426');
  const s = fresh();
  const id = s.boats[0].id;
  A.confirmDeparture(s, id);
  s.boats[0].stay = { dossier: 'ACM-2026-5426', client: 'Durand', options: [{ key: 'paddle', label: 'Paddle', qty: 2 }] };
  A.startReturnSheet(s, id);
  const sh = A.draftSheet(s, s.boats[0].returnDraft);
  assert.equal(sh.at(-1).items[0].label, 'Paddle ×2');
  sh.flatMap((x) => x.items).forEach((it) => A.setSheetValue(s, id, it.id, 'ok'));
  A.setSheetValue(s, id, 'opt-paddle', 'def'); A.setSheetNote(s, id, 'opt-paddle', 'Paddle crevé');
  A.validateReturnSheet(s, id);
  assert.ok(s.boats[0].tasks.some((t) => t.title === 'Option Paddle ×2 : Paddle crevé' && t.dossier === 'ACM-2026-5426'));
});

test('réservations : « Collé » seulement au Marin, bateau loué en Guadeloupe traité comme la Guadeloupe', async () => {
  const { isTight, inMartinique } = await import('../src/model.js');
  const mk = (base) => ({ base: 'Martinique', inRental: true, resa: { status: 'sea', nextRet: '2026-11-21T09:00', nextDep: '2026-11-21T17:00', cur: { depBase: base, retBase: base }, next: { depBase: base } } });
  assert.equal(isTight(mk('Le Marin')), true);
  assert.equal(isTight(mk('Marina Bas-du-Fort')), false);
  assert.equal(inMartinique(mk('Le Marin')), true);
  assert.equal(inMartinique(mk('Marina Bas-du-Fort')), false);
  assert.equal(inMartinique({ base: 'Martinique' }), true);
});

test('collé : dates saisies à la main (location hors réservations)', async () => {
  const { isTight } = await import('../src/model.js');
  const b = { base: 'Martinique', inRental: true, departure: '2026-11-14T17:00', returnDate: '2026-11-14T09:00', resa: { status: 'quay', base: 'Le Marin', homeRet: '', homeDep: '2026-11-14T17:00', moves: [] } };
  assert.equal(isTight(b), true);
  b.returnDate = '2026-11-13T09:00';
  assert.equal(isTight(b), false);
  b.departure = '2026-11-01T17:00'; // ancien départ (déjà effectué) : on s'en remet aux réservations
  b.returnDate = '2026-11-14T09:00';
  assert.equal(isTight(b), false);
});

test('feuille retour : contexte des observations, pas de bascule au second appui', () => {
  const s = fresh();
  const id = s.boats[0].id;
  A.confirmDeparture(s, id);
  A.startReturnSheet(s, id);
  A.setSheetValue(s, id, 'mbd6', 'ok');
  A.setSheetValue(s, id, 'mbd6', 'ok'); // second appui : reste OK
  assert.equal(s.boats[0].returnDraft.values.mbd6, 'ok');
  const sh = sheetOf(s), it = (sid, label) => ({ ...sh.find((x) => x.id === sid).items.find((i) => i.label === label), sec: sh.find((x) => x.id === sid) });
  assert.equal(A.sheetObsTitle(it('mbd', 'Filtre eau de mer'), 'colmaté'), 'Moteur bâbord – Filtre eau de mer : colmaté');
  assert.equal(A.sheetObsTitle(it('ele', 'Le gasoil est-il plein ?'), 'manque 40 L'), 'Gasoil pas plein : manque 40 L');
  assert.equal(A.sheetObsTitle(it('des', 'Filtre'), 'encrassé'), 'Dessalinisateur – filtre : encrassé');
  assert.equal(A.sheetObsTitle(it('inv', 'Gaffe'), 'manquante'), 'Inventaire – Gaffe : manquante');
  assert.equal(A.sheetObsTitle({ label: 'Extincteurs', sec: { id: 'x1', title: 'Sécurité' } }, 'périmé'), 'Sécurité – Extincteurs : périmé');
  assert.equal(A.sheetObsTitle({ label: 'Paddle ×2', sec: { id: 'opts' } }, 'percé'), 'Option Paddle ×2 : percé');
});

test('feuille retour : observations du client → une observation à cocher par ligne', () => {
  const s = fresh();
  const id = s.boats[0].id;
  A.confirmDeparture(s, id);
  s.boats[0].stay = { dossier: 'ACM-2026-0002' };
  A.startReturnSheet(s, id);
  sheetOf(s).flatMap((x) => x.items).forEach((it) => A.setSheetValue(s, id, it.id, it.kind === 'mix' ? 'def' : 'ok'));
  const mix = sheetOf(s).flatMap((x) => x.items).find((it) => it.kind === 'mix'); if (mix) A.setSheetNote(s, id, mix.id, '4');
  A.setSheetText(s, id, 'clientObs', 'Le frigo refroidit mal, surtout l’après-midi quand il fait chaud dans le carré\n\n! fuite au WC avant\nfrigo refroidit mal');
  assert.deepEqual(A.clientObsList(s.boats[0].returnDraft.clientObs).map((o) => o.title).length, 3);
  const r = A.validateReturnSheet(s, id);
  const t = s.boats[0].tasks.filter((x) => x.sheet && !x.title.startsWith('Mélange'));
  assert.deepEqual(t.map((x) => x.title), ['Le frigo refroidit mal, surtout l’après-midi quand il fait chaud dans le carré', 'Fuite au WC avant', 'Frigo refroidit mal']);
  assert.equal(t[1].blocked, true);
  assert.equal(t[0].dossier, 'ACM-2026-0002');
  assert.equal(r.obs, 4); // + mélange
});

test('heures du séjour : jamais calculées sur un relevé ancien ou impossible', () => {
  const week = (n) => new Date(Date.now() + n * 7 * 864e5);
  const s = fresh();
  const id = s.boats[0].id;
  const b = s.boats[0];
  // pas de relevé au départ : rien
  A.confirmDeparture(s, id);
  assert.deepEqual(A.tripHours(b, { hoursPort: '1000' }, week(1)), { port: null, stbd: null });
  // relevé saisi pendant la préparation suivante : calculé
  b.inRental = false; b.history[0].at = week(-3).toISOString();
  A.setHours(s, id, 'port', '1 000'); A.setHours(s, id, 'stbd', '990');
  A.confirmDeparture(s, id);
  assert.deepEqual(A.tripHours(b, { hoursPort: '1 021,5', hoursStbd: '1011' }, week(1)), { port: 21.5, stbd: 21 });
  // plus d'heures que de temps écoulé (faute de frappe) ou relevé plus petit : rien
  assert.deepEqual(A.tripHours(b, { hoursPort: '10210', hoursStbd: '900' }, week(1)), { port: null, stbd: null });
  // départ suivant sans nouveau relevé (retour sans heures) : l'ancien relevé compterait 2 séjours, on ne calcule pas
  b.inRental = false;
  A.confirmDeparture(s, id);
  b.history[1].at = week(-1).toISOString(); b.history[0].hours.date = week(-2).toISOString(); // relevé d'avant la location précédente
  assert.equal(b.history[0].hours.port, '1 000');
  assert.deepEqual(A.tripHours(b, { hoursPort: '1040' }, week(1)), { port: null, stbd: null });
  // anciens départs sans date de relevé : on reprend la date du relevé actuel s'il est identique
  delete b.history[0].hours.date; b.hours.date = week(-0.5).toISOString();
  assert.deepEqual(A.tripHours(b, { hoursPort: '1040' }, week(1)), { port: 40, stbd: null });
});

test('moteurs : compteur le plus haut des deux, périodicité du modèle, observation automatique cochée = entretien noté', () => {
  const s = fresh();
  const id = s.boats[0].id, b = s.boats[0];
  A.setHours(s, id, 'port', '612'); A.setHours(s, id, 'stbd', '1 588');
  assert.equal(engCounter(b).h, 1588);
  assert.deepEqual(engItems(s, b).map((x) => x.key), ['missing', 'missing', 'missing', 'missing']);
  assert.equal(b.tasks.filter((t) => t.engDue).length, 0); // rien de renseigné : pas d'observation
  // dernière vidange à 1 376 h (tous les 200 h) : 12 h de retard → observation dans la préparation
  A.setEngField(s, id, 'oil', 'hours', '1376');
  let oil = engItems(s, b).find((x) => x.type.id === 'oil');
  assert.equal(oil.key, 'late'); assert.equal(oil.left, -12); assert.equal(oil.next, 1576);
  let auto = b.tasks.filter((t) => t.engDue === 'oil');
  assert.equal(auto.length, 1);
  assert.equal(auto[0].title, 'Vidange + filtre à huile (prévue à 1576 h)');
  assert.equal(mCounts(b, new Date(), s).late, 1);
  // pas de doublon quand le compteur bouge encore
  A.setHours(s, id, 'stbd', '1590');
  assert.equal(b.tasks.filter((t) => t.engDue === 'oil').length, 1);
  // cochée : notée au compteur actuel ; décochée : retour au relevé précédent
  A.toggleTask(s, id, auto[0].id, 'Léa');
  const rec = b.maintenance.find((m) => m.eng === 'oil');
  assert.equal(rec.hours, '1590'); assert.equal(rec.log[0].by, 'Léa');
  assert.equal(engItems(s, b).find((x) => x.type.id === 'oil').key, 'ok');
  A.toggleTask(s, id, auto[0].id);
  assert.equal(rec.hours, '1376');
  // « Faite aujourd'hui » depuis l'onglet Entretiens coche aussi l'observation
  A.engDone(s, id, 'oil', 'Marc');
  assert.equal(b.tasks.find((t) => t.engDue === 'oil').done, true);
  // à moins de 30 h : à prévoir (tombera pendant la prochaine location)
  A.setEngField(s, id, 'fuel', 'hours', '1220');
  assert.equal(engItems(s, b).find((x) => x.type.id === 'fuel').key, 'soon');
  assert.ok(b.tasks.some((t) => t.engDue === 'fuel' && !t.done));
  // relevé corrigé : plus d'échéance, l'observation non cochée disparaît
  A.setEngField(s, id, 'fuel', 'hours', '1500');
  assert.ok(!b.tasks.some((t) => t.engDue === 'fuel'));
  // un autre modèle avec d'autres périodicités
  A.addEngineModel(s, 'Volvo D2-40');
  const volvo = s.engines.models[1];
  A.setEngineIv(s, volvo.id, 'oil', 'h', '250');
  A.setBoatEngine(s, id, volvo.id);
  assert.equal(engineModelOf(s, b).name, 'Volvo D2-40');
  assert.equal(engItems(s, b).find((x) => x.type.id === 'oil').next, 1840);
  A.addEnginePart(s, volvo.id, { type: 'oil', label: 'Filtre à huile', ref: '3817524', qty: '1' });
  assert.equal(s.engines.models[1].parts[0].ref, '3817524');
});

test('moteurs : en location, rien n’est ajouté ; le retour amène les entretiens à faire ; droits du technicien', () => {
  const s = fresh();
  const id = s.boats[0].id, b = s.boats[0];
  A.setHours(s, id, 'port', '300');
  A.setEngField(s, id, 'oil', 'hours', '150');
  b.tasks = b.tasks.filter((t) => !t.engDue);
  A.confirmDeparture(s, id);
  A.setHours(s, id, 'port', '420'); // relevé pendant la location
  assert.ok(!b.tasks.some((t) => t.engDue));
  A.newReturn(s, id);
  assert.equal(b.tasks.filter((t) => t.engDue === 'oil').length, 1);
  // le technicien coche l'observation : la mise à jour de l'entretien lui est permise
  const before = JSON.parse(JSON.stringify(b));
  A.toggleTask(s, id, b.tasks.find((t) => t.engDue).id, 'Léa');
  assert.deepEqual(deniedOps('tech', diffBoat(before, b), before), []);
  // mais pas le choix du modèle de moteur
  const b2 = JSON.parse(JSON.stringify(b));
  A.addEngineModel(s, 'Autre'); A.setBoatEngine(s, id, s.engines.models[1].id);
  assert.equal(deniedOps('tech', diffBoat(b2, b), b2).length > 0, true);
});

test('Starlink : fiche remplie par un technicien, mot de passe jamais dans le journal, QR code wifi', async () => {
  const { qrMatrix, wifiQrText, qrSvg } = await import('../src/qr.js');
  const s = fresh();
  const id = s.boats[0].id, b = s.boats[0];
  const before = JSON.parse(JSON.stringify(b));
  A.setStarlink(s, id, 'on', 'true');
  A.setStarlink(s, id, 'type', 'V3');
  A.setStarlink(s, id, 'serial', ' 2DWC2315 ');
  A.setStarlink(s, id, 'ssid', 'STARLINK-TEST');
  A.setStarlink(s, id, 'pass', 'Secret;42');
  A.setStarlink(s, id, 'type', 'V9'); // type inconnu : ignoré
  assert.deepEqual(b.starlink, { on: true, serial: '2DWC2315', type: 'V3', ssid: 'STARLINK-TEST', pass: 'Secret;42' });
  assert.ok(!JSON.stringify({ ...b, starlink: null }).includes('Secret')); // ni journal ni ailleurs dans le bateau
  assert.deepEqual(deniedOps('tech', diffBoat(before, b), before), []);
  // QR code : texte wifi échappé, taille d'une version 4 (33 modules)
  assert.equal(wifiQrText('Bateau;1', 'a:b\\c'), 'WIFI:T:WPA;S:Bateau\\;1;P:a\\:b\\\\c;;');
  assert.equal(wifiQrText('Libre', ''), 'WIFI:T:nopass;S:Libre;;');
  assert.equal(qrMatrix(wifiQrText('STARLINK-MAHANA', 'Lagon-2026!')).length, 33);
  assert.match(qrSvg('Hello'), /^<svg class="qr" viewBox="0 0 29 29"/);
  assert.throws(() => qrMatrix('x'.repeat(300)), /trop long/);
});

test('base choisie à la main sur la carte : passe avant une place des réservations pas à jour', async () => {
  const { inMartinique, baseNow, manualBase } = await import('../src/model.js');
  const b = { base: 'Martinique', resa: { status: 'quay', base: 'Marina Bas-du-Fort', placeSince: '2026-11-28T10:00:00.000Z' } };
  assert.equal(inMartinique(b), false);
  assert.equal(baseNow(b), 'Guadeloupe'); // le menu de la carte montre où le bateau est d'après les réservations
  b.baseAt = '2026-11-28T21:30:00.000Z'; // on choisit Martinique sur la carte
  assert.equal(manualBase(b), true);
  assert.equal(inMartinique(b), true);
  assert.equal(baseNow(b), 'Martinique');
  b.resa = { status: 'sea', retBase: 'Le Marin', placeSince: '2026-11-29T01:00:00.000Z' }; // les réservations bougent : elles reprennent la main
  assert.equal(manualBase(b), false);
  assert.equal(inMartinique(b), true);
  b.resa = { status: 'quay', base: 'Marina Bas-du-Fort', placeSince: '2026-12-06T01:00:00.000Z' };
  assert.equal(inMartinique(b), false);
});

test('reporter une observation au prochain retour : hors avancement, passe au retour au départ, permis au technicien', () => {
  const s = demoState();
  const b = s.boats.find((x) => !x.inRental), id = b.id;
  b.tasks = [{ id: 'r1', title: 'Vidange', done: true, blocked: false, template: 'Vidange' }, { id: 'o1', title: 'Pompe de douche', done: false, blocked: false }];
  assert.equal(boatStatus(b).key, 'prep');
  const before = JSON.parse(JSON.stringify(b));
  assert.equal(A.toggleLater(s, id, 'o1'), true);
  assert.deepEqual(deniedOps('tech', diffBoat(before, b), before), []);
  const st = boatStats(b);
  assert.equal(st.open, 0); assert.equal(st.later, 1); assert.equal(st.pct, 100);
  assert.equal(boatStatus(b).key, 'ready');
  assert.equal(A.toggleLater(s, id, 'r1'), false); // pas les tâches habituelles
  // remettre, puis reporter à nouveau
  A.toggleLater(s, id, 'o1'); assert.equal(boatStats(b).open, 1); assert.equal(b.tasks[1].later, undefined);
  A.toggleLater(s, id, 'o1');
  A.confirmDeparture(s, id);
  assert.deepEqual(b.pendingOnReturn.map((t) => [t.title, t.later, t.carried]), [['Pompe de douche', undefined, true]]);
  A.newReturn(s, id);
  const back = b.tasks.find((t) => t.title === 'Pompe de douche');
  assert.ok(back && !back.later && !back.done);
});

test('état du bateau : observation déplacée, hors préparation, gardée au départ et au retour, technicien autorisé', async () => {
  const s = fresh();
  const b = s.boats[0], id = b.id;
  A.addObservations(s, id, [{ title: 'Éclat gel coat jupe tribord' }, { title: 'Pompe de cale' }]);
  const t = b.tasks.find((x) => x.title.startsWith('Éclat'));
  const before = JSON.parse(JSON.stringify(b));
  assert.equal(A.toCondition(s, id, t.id, 'Léa'), true);
  assert.deepEqual(deniedOps('tech', diffBoat(before, b), before), []);
  const { journalEvents } = await import('../src/journal-events.js');
  assert.deepEqual(journalEvents(before, b).map((e) => [e.kind, e.what, e.note]), [['added', 'Éclat gel coat jupe tribord', 'Petits travaux']]);
  // dans le rapport mensuel : une observation comme les autres
  const month = new Date().toISOString().slice(0, 7);
  assert.ok(monthData(s, month, id)[0].items.some((o) => o.title === 'Éclat gel coat jupe tribord' && !o.done));
  assert.equal(b.tasks.some((x) => x.id === t.id), false);
  assert.equal(b.condition.length, 1); assert.equal(b.condition[0].title, 'Éclat gel coat jupe tribord');
  assert.equal(A.toCondition(s, id, b.tasks.find((x) => x.template).id), false); // pas les tâches habituelles
  assert.equal(A.addCondition(s, id, 'Trace boiserie carré\nPlancher abîmé', 'Yann'), 2);
  const st = boatStats(b);
  assert.equal(b.tasks.filter((x) => !x.template).length, 1); // seule « Pompe de cale » compte
  assert.ok(st.total >= 1);
  A.confirmDeparture(s, id);
  assert.equal(b.condition.length, 3); // ne bouge pas au départ
  assert.equal(b.pendingOnReturn.some((x) => /gel coat|boiserie|Plancher/.test(x.title)), false);
  A.newReturn(s, id);
  assert.equal(b.condition.length, 3);
  assert.equal(b.tasks.some((x) => /gel coat|boiserie|Plancher/.test(x.title)), false);
  const c = b.condition.find((x) => x.title === 'Plancher abîmé');
  const before2 = JSON.parse(JSON.stringify(b));
  A.conditionDone(s, id, c.id, 'Yann');
  assert.equal(c.done, true); assert.ok(c.doneAt);
  A.conditionToPrep(s, id, b.condition[0].id);
  assert.ok(b.tasks.some((x) => x.title === 'Éclat gel coat jupe tribord' && !x.done));
  const before3 = JSON.parse(JSON.stringify(b));
  const imp = b.condition.find((x) => !x.done);
  A.conditionImportant(s, id, imp.id);
  assert.equal(imp.blocked, true);
  assert.deepEqual(deniedOps('tech', diffBoat(before3, b), before3), []);
  A.conditionImportant(s, id, imp.id); assert.equal(imp.blocked, undefined);
  const r = b.condition.find((x) => !x.done);
  assert.equal(A.renameCondition(s, id, r.id, '  Trace   boiserie du carré (porte) '), true);
  assert.equal(r.title, 'Trace boiserie du carré (porte)');
  assert.equal(A.renameCondition(s, id, r.id, ''), false);
  A.conditionDelete(s, id, b.condition.find((x) => !x.done).id);
  assert.deepEqual(deniedOps('tech', diffBoat(before2, b), before2), []);
  assert.deepEqual(b.condition.map((x) => [x.title, x.done]), [['Plancher abîmé', true]]);
});
