import test from 'node:test';
import assert from 'node:assert/strict';

const { openDb, applySync } = await import('../server/lib.js');
const { initMail, enqueueSheets, processMail, saveMailSettings, mailStatus, sheetMail } = await import('../server/mail.js');
const { sheetPdf, sheetFileName } = await import('../server/sheet-pdf.js');
const A = await import('../src/actions.js');
const M = await import('../src/model.js');
const { diffBoat } = await import('../src/merge.js');

function fleet() {
  const db = openDb(':memory:');
  initMail(db);
  const s = M.emptyState();
  A.addBoat(s, { name: 'Palomas', base: 'Martinique' });
  applySync(db, null, { boats: s.boats }, { role: 'manager', name: 'Chef' });
  return db;
}
const boatOf = (db) => JSON.parse(db.prepare('SELECT data FROM boats').get().data);
function techDoes(db, fn) {
  const s = M.normalizeState({ boats: [boatOf(db)] });
  const before = JSON.parse(JSON.stringify(s.boats[0]));
  fn(s, s.boats[0].id);
  return applySync(db, null, { patches: [{ id: before.id, ops: diffBoat(before, s.boats[0]) }] }, { role: 'tech', name: 'Léa' });
}
function validateSheet(db) {
  techDoes(db, (s, id) => A.confirmDeparture(s, id));
  techDoes(db, (s, id) => { A.startReturnSheet(s, id, 'Léa'); s.boats[0].returnDraft.stay = { dossier: 'ACM-2026-5426', client: 'Durand' }; });
  techDoes(db, (s, id) => {
    M.sheetOf(s).flatMap((x) => x.items).forEach((it) => A.setSheetValue(s, id, it.id, it.kind === 'mix' ? 'def' : 'ok'));
    const mix = M.sheetOf(s).flatMap((x) => x.items).find((it) => it.kind === 'mix'); A.setSheetNote(s, id, mix.id, '5');
    A.setSheetValue(s, id, 'cui2', 'def'); A.setSheetNote(s, id, 'cui2', 'ne refroidit plus'); A.setSheetBill(s, id, 'cui2', true);
    A.setSheetText(s, id, 'clientObs', 'Fuite au WC avant');
    A.setSheetText(s, id, 'billToday', 'Gasoil 40 L'); A.setSheetDiver(s, id, true);
  });
  return techDoes(db, (s, id) => A.validateReturnSheet(s, id, 'Léa'));
}
const cfg = { key: 'xkeysib-test', from: 'hublot@acm.test', fromName: 'Hublot', url: 'https://hublot.test/' };

test('e-mail : la feuille validée part une fois, avec le PDF nommé', async () => {
  const db = fleet();
  const r = validateSheet(db);
  assert.equal(r.sheets.length, 1);
  enqueueSheets(db, r.sheets);
  enqueueSheets(db, r.sheets); // envoi rejoué : pas de doublon
  const sent = [];
  const fetchImpl = async (url, o) => { sent.push({ url, body: JSON.parse(o.body), key: o.headers['api-key'] }); return { ok: true, status: 201, json: async () => ({}) }; };
  assert.equal(await processMail(db, { cfg, fetchImpl }), 0); // pas encore de destinataire : on attend
  saveMailSettings(db, { to: 'anthony@acm.test; bureau@acm.test' });
  const lines = [];
  assert.equal(await processMail(db, { cfg, fetchImpl, journal: (b, k, w) => lines.push(k) }), 1);
  assert.equal(await processMail(db, { cfg, fetchImpl }), 0);
  assert.equal(sent.length, 1);
  const m = sent[0].body;
  assert.equal(sent[0].url, 'https://api.brevo.com/v3/smtp/email');
  assert.equal(sent[0].key, 'xkeysib-test');
  assert.deepEqual(m.to.map((x) => x.email), ['anthony@acm.test', 'bureau@acm.test']);
  assert.match(m.subject, /Feuille retour · Palomas · dossier 5426 · 2 défauts/);
  assert.match(m.attachment[0].name, /^Feuille retour - Palomas - \d{2}-\d{2}-\d{4}\.pdf$/);
  assert.match(Buffer.from(m.attachment[0].content, 'base64').subarray(0, 8).toString(), /^%PDF-1\.4/);
  assert.match(m.htmlContent, /Frigo : ne refroidit plus/);
  assert.match(m.htmlContent, /Fuite au WC avant/);
  assert.match(m.htmlContent, /BUREAU<\/div>[\s\S]*Gasoil 40 L[\s\S]*Plongeur passé : <b[^>]*>OUI/);
  assert.deepEqual(lines, ['mail']);
  assert.equal(mailStatus(db)[0].status, 'sent');
});

test('e-mail : en cas d’échec, nouvel essai plus tard ; adresses vérifiées', async () => {
  const db = fleet();
  enqueueSheets(db, validateSheet(db).sheets);
  saveMailSettings(db, { to: ['anthony@acm.test'] });
  const fail = async () => ({ ok: false, status: 401, json: async () => ({ message: 'Key not found' }) });
  assert.equal(await processMail(db, { cfg, fetchImpl: fail }), 0);
  const st = mailStatus(db)[0];
  assert.equal(st.status, 'wait');
  assert.match(st.error, /Brevo 401 : Key not found/);
  assert.throws(() => saveMailSettings(db, { to: 'pas-une-adresse' }), /Adresse invalide/);
});

test('PDF : accents, plusieurs pages, nom du fichier', () => {
  const db = fleet();
  validateSheet(db);
  const b = boatOf(db), r = b.returnSheets[0];
  const pdf = sheetPdf('Ter’happy', r).toString('latin1');
  assert.match(pdf, /^%PDF-1\.4/);
  assert.match(pdf, /%%EOF\n$/);
  assert.match(pdf, /\/Count [12] /);
  assert.ok(pdf.includes('Ter\\222happy')); // apostrophe typographique en WinAnsi
  assert.equal(sheetFileName('Isla / Madinina', { at: '2026-11-10T14:30:00Z' }), 'Feuille retour - Isla Madinina - 10-11-2026.pdf');
  assert.match(sheetMail(b, r, cfg).html, /#\/retour\//);
});

test('PDF à jour : les observations ajoutées après la feuille, jusqu’au départ suivant', async () => {
  const { sheetExtras } = await import('../server/sheet-pdf.js');
  const { createApp } = await import('../server/server.js');
  const { addUser } = await import('../server/lib.js');
  const db = fleet();
  validateSheet(db);
  techDoes(db, (s, id) => A.addObservations(s, id, [{ title: 'Taud de cockpit decousu' }, { title: 'Pompe de cale HS', blocked: true }]));
  let b = boatOf(db), r = b.returnSheets[0];
  assert.deepEqual(sheetExtras(b, r).map((x) => x.title), ['Taud de cockpit decousu', 'Pompe de cale HS']);
  let pdf = sheetPdf(b.name, r, { extra: sheetExtras(b, r) }).toString('latin1');
  assert.match(pdf, /Fuite au WC avant/); // les observations de la feuille restent
  assert.match(pdf, /Taud de cockpit decousu/);
  // départ suivant : la liste s'arrête là
  techDoes(db, (s, id) => A.confirmDeparture(s, id));
  techDoes(db, (s, id) => A.newReturn(s, id));
  techDoes(db, (s, id) => A.addObservations(s, id, [{ title: 'Apres le depart suivant' }]));
  b = boatOf(db); r = b.returnSheets[0];
  assert.deepEqual(sheetExtras(b, r).map((x) => x.title), ['Taud de cockpit decousu', 'Pompe de cale HS']);
  // par le serveur : connecté seulement, technicien compris
  addUser(db, { email: 'tech@acm.test', name: 'Léa', role: 'tech', password: 'motdepasse-tech1' });
  const { server } = createApp({ db, log: { error() {} } });
  await new Promise((ok) => server.listen(0, ok));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const q = `/api/sheet.pdf?boat=${b.id}&sheet=${r.id}`;
    assert.equal((await fetch(base + q)).status, 401);
    const lg = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hublot': '1' }, body: JSON.stringify({ email: 'tech@acm.test', password: 'motdepasse-tech1' }) });
    const cookie = (lg.headers.get('set-cookie') || '').split(';')[0];
    const res = await fetch(base + q, { headers: { cookie } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/pdf');
    assert.match(res.headers.get('content-disposition'), /^inline; filename="Feuille retour - Palomas - \d{2}-\d{2}-\d{4}\.pdf"/);
    assert.match(Buffer.from(await res.arrayBuffer()).toString('latin1'), /Pompe de cale HS/);
    assert.equal((await fetch(base + `/api/sheet.pdf?boat=${b.id}&sheet=nope`, { headers: { cookie } })).status, 404);
  } finally { server.close(); }
});

test('observation modifiée : texte corrigé partout (y compris le PDF à jour), pas les options ni les tâches habituelles', async () => {
  const { sheetCurrent } = await import('../server/sheet-pdf.js');
  const db = fleet();
  validateSheet(db);
  let b = boatOf(db), r = b.returnSheets[0];
  const fridge = b.tasks.find((t) => t.sheet === r.id && /Frigo/.test(t.title));
  const client = b.tasks.find((t) => t.sheet === r.id && /WC/.test(t.title));
  assert.equal(fridge.src, 'cui2');
  assert.equal(client.src, 'c0');
  // un technicien corrige deux observations nées de la feuille
  const res = techDoes(db, (s, id) => { A.renameTask(s, id, fridge.id, 'Frigo : ne refroidit plus, thermostat HS'); A.renameTask(s, id, client.id, 'Fuite au WC arrière'); });
  assert.deepEqual(res.rejected || [], []);
  b = boatOf(db); r = b.returnSheets[0];
  const pdf = sheetPdf(b.name, r, { current: sheetCurrent(b, r) }).toString('latin1');
  assert.match(pdf, /thermostat HS/);
  assert.match(pdf, /Fuite au WC arri\\350re/);
  assert.doesNotMatch(pdf, /Fuite au WC avant/);
  // la feuille elle-même (ce qui a été saisi au retour) ne change pas
  assert.equal(r.clientObs, 'Fuite au WC avant');
  // tâches habituelles et options client : pas modifiables ici
  const s = M.normalizeState({ boats: [b] });
  const tpl = s.boats[0].tasks.find((t) => t.template);
  assert.equal(A.renameTask(s, b.id, tpl.id, 'Autre'), false);
  s.boats[0].tasks.push({ id: 'o1', title: 'Option client : Paddle', opt: 'paddle', done: false });
  assert.equal(A.renameTask(s, b.id, 'o1', 'Paddle x3'), false);
  // « à reprendre au retour » aussi
  s.boats[0].pendingOnReturn.push({ id: 'p1', title: 'Voile d’avant à recoudre', done: false });
  assert.equal(A.renameTask(s, b.id, 'p1', 'Génois à recoudre'), true);
  assert.equal(s.boats[0].pendingOnReturn.find((t) => t.id === 'p1').title, 'Génois à recoudre');
});
