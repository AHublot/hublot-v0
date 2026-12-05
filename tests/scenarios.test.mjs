// Scénarios bout à bout : options client (réservations) et pré-remplissage de la feuille retour.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compactResa, resaOps } from '../server/resa.js';
import { applyOps, diffBoat, deniedOps } from '../src/merge.js';
import * as A from '../src/actions.js';
import { emptyState, newBoat, boatStats, pendingObs } from '../src/model.js';
import { boatReport } from '../src/whatsapp.js';
const check = (label, cond, detail = '') => assert.ok(cond, `${label}${detail ? ` → ${detail}` : ''}`);
const iso = (h) => new Date(Date.now() + h * 3600e3).toISOString();
const opts = (b, list = 'tasks') => b[list].filter((t) => t.opt).map((t) => `${t.title.replace('Option client : ', '')}${t.done ? '✓' : ''}[${t.dossier}]`).sort().join(', ');
const P = (q = 1) => ({ nom: 'Stand Up Paddle', quantite: q });
const stay = (dossier, depH, retH, options, base = 'Le Marin', client = 'Durand') => ({ dossier, depart: { date: iso(depH), base }, retour: { date: iso(retH), base: 'Le Marin' }, chef_de_bord: { nom: client, telephone: '0696000000', email: 'x@y.z' }, options });
const quay = (next) => ({ statut: 'a_quai', base_actuelle: 'Le Marin', prochain_depart: next ? { date: next.depart.date, base: next.depart.base } : null, prochain_sejour: next || null });
const sea = (cur, next) => ({ statut: 'en_mer', base_actuelle: 'Le Marin', prochain_depart: next ? { date: next.depart.date, base: next.depart.base } : null, prochain_retour: { date: cur.retour.date, base: 'Le Marin' }, sejour_en_cours: cur, prochain_sejour: next || null });
// le serveur actualise : mêmes opérations que syncResa, appliquées par applyOps comme sur le VPS
function refresh(s, b, d) { const nb = applyOps(b, resaOps(b, compactResa(d)), { by: '' }); Object.assign(b, nb); for (const k of Object.keys(b)) if (!(k in nb)) delete b[k]; }
function fresh(name = 'Coiba', base = 'Martinique') { const s = emptyState(); const b = newBoat({ name, base }, s.templates); s.boats.push(b); return { s, b }; }

test('options client · 1. Création et mises à jour, bateau à quai', () => { const { s, b } = fresh();
  const A1 = stay('A', 48, 7 * 24, [P(1), { nom: 'Starlink à bord', quantite: 1 }, { nom: 'Annexe', quantite: 1 }, { nom: 'Linge de lit', quantite: 1 }]);
  refresh(s, b, quay(A1));
  check('options utiles créées (annexe, linge de lit ignorés)', opts(b) === 'Paddle[A], Starlink[A]', opts(b));
  refresh(s, b, quay(A1));
  check('actualiser à nouveau : pas de doublon', opts(b) === 'Paddle[A], Starlink[A]', opts(b));
  refresh(s, b, quay({ ...A1, options: [P(1), P(2), { nom: 'Starlink à bord', quantite: 1 }] }));
  check('deux lignes Paddle (1 + 2) → Paddle ×3', opts(b) === 'Paddle ×3[A], Starlink[A]', opts(b));
  refresh(s, b, quay({ ...A1, options: [P(3)] }));
  check('Starlink annulé (pas coché) → supprimé', opts(b) === 'Paddle ×3[A]', opts(b));
  refresh(s, b, quay({ ...A1, options: [P(3), { nom: 'Kayak', quantite: 2 }] }));
  check('Kayak ajouté au dernier moment', opts(b) === 'Kayak ×2[A], Paddle ×3[A]', opts(b));
  const k = b.tasks.find((t) => t.opt === 'kayak'); A.toggleTask(s, b.id, k.id, 'Yann');
  refresh(s, b, quay({ ...A1, options: [P(3)] }));
  check('Kayak coché puis annulé → gardé avec sa coche (choix validé)', opts(b) === 'Kayak ×2✓[A], Paddle ×3[A]', opts(b));
  check('option non modifiable à la main', A.renameTask(s, b.id, b.tasks.find((t) => t.opt).id, 'autre') === false);
  check('option non reportable', A.toggleLater(s, b.id, b.tasks.find((t) => t.opt).id) === false);
  const st = boatStats(b); check('option comptée dans l’avancement et « options à embarquer »', st.optOpen === 1 && st.open >= 1, JSON.stringify({ optOpen: st.optOpen }));
}
);

test('options client · 2. Location au départ de Guadeloupe', () => { const { s, b } = fresh();
  refresh(s, b, quay(stay('G', 48, 7 * 24, [P(2)], 'Marina Bas-du-Fort')));
  check('aucune option créée (embarquées là-bas)', opts(b) === '', opts(b));
}
);

test('options client · 3. Départ signalé à l’heure, location, prochaine location, retour', () => { const { s, b } = fresh();
  const A1 = stay('A', 1, 7 * 24, [P(2), { nom: 'Starlink', quantite: 1 }]);
  const B1 = stay('B', 10 * 24, 17 * 24, [{ nom: 'Kayak', quantite: 1 }], 'Le Marin', 'Martin');
  refresh(s, b, quay(A1));
  A.toggleTask(s, b.id, b.tasks.find((t) => t.opt === 'paddle').id, 'Yann'); // paddle embarqué, Starlink oublié
  A.confirmDeparture(s, b.id);
  check('séjour A enregistré avec ses options (feuille retour)', b.stay?.dossier === 'A' && b.stay.options.map((o) => o.label).join() === 'Paddle,Starlink', JSON.stringify(b.stay));
  check('options de A non reportées au retour', !b.pendingOnReturn.some((t) => t.opt), opts(b, 'pendingOnReturn'));
  check('options de A dans l’archive du départ', b.history[0].tasks.filter((t) => t.opt).length === 2);
  check('aucun téléphone ni e-mail gardé', !JSON.stringify(b).includes('0696000000') && !JSON.stringify(b).includes('x@y.z'));
  refresh(s, b, sea(A1, B1));
  check('options de B → « à reprendre au retour »', opts(b, 'pendingOnReturn') === 'Kayak[B]', opts(b, 'pendingOnReturn'));
  check('pas compté dans la bulle « à reprendre » de la carte', pendingObs(b).length === 0);
  refresh(s, b, sea(A1, { ...B1, options: [{ nom: 'Kayak', quantite: 2 }, P(1)] }));
  check('B change pendant la location : mis à jour', opts(b, 'pendingOnReturn') === 'Kayak ×2[B], Paddle[B]', opts(b, 'pendingOnReturn'));
  A.startReturnSheet(s, b.id, 'Yann');
  const sh = A.draftSheet(s, b.returnDraft).find((x) => x.id === 'opts');
  check('feuille retour : « Options du séjour » = celles de A', sh && sh.items.map((i) => i.label).join() === 'Paddle ×2,Starlink', JSON.stringify(sh?.items));
  A.cancelReturnSheet(s, b.id);
  A.newReturn(s, b.id);
  check('au retour : options de B dans la préparation', opts(b) === 'Kayak ×2[B], Paddle[B]', opts(b));
  check('… et plus « à reprendre »', b.pendingOnReturn.length === 0);
  refresh(s, b, quay(B1));
  check('actualisation après retour : B revient à Kayak seul, pas de doublon', opts(b) === 'Kayak[B]', opts(b));
}
);

test('options client · 4. Départ signalé en retard (corrigé en v3.20.2)', () => { const { s, b } = fresh();
  const A1 = stay('A', -3, 7 * 24, [P(1), { nom: 'Starlink', quantite: 1 }]);
  const B1 = stay('B', 10 * 24, 17 * 24, [{ nom: 'Kayak', quantite: 1 }], 'Le Marin', 'Martin');
  refresh(s, b, quay({ ...A1, depart: { date: iso(1), base: 'Le Marin' } }));
  const dep = b.departure;
  refresh(s, b, sea(A1, B1));
  check('préparation inchangée (pas de Kayak de B)', opts(b) === 'Paddle[A], Starlink[A]', opts(b));
  check('date de départ gardée (rappel « À signaler »)', b.departure === dep);
  A.confirmDeparture(s, b.id);
  check('séjour A enregistré tout de suite', b.stay?.dossier === 'A' && !!b.returnDate);
  refresh(s, b, sea(A1, B1));
  check('puis options de B au retour', opts(b, 'pendingOnReturn') === 'Kayak[B]', opts(b, 'pendingOnReturn'));
}
);

test('options client · 5. Le client change (A annule, B devient le prochain)', () => { const { s, b } = fresh();
  refresh(s, b, quay(stay('A', 48, 7 * 24, [P(1), { nom: 'Starlink', quantite: 1 }])));
  refresh(s, b, quay(stay('B', 72, 9 * 24, [{ nom: 'Kayak', quantite: 1 }], 'Le Marin', 'Martin')));
  check('options de A retirées, celles de B ajoutées', opts(b) === 'Kayak[B]', opts(b));
}
);

test('options client · 6. Technicien et synchronisation', () => { const { s, b } = fresh();
  refresh(s, b, quay(stay('A', 48, 7 * 24, [P(1)])));
  const before = JSON.parse(JSON.stringify(b)), t = b.tasks.find((x) => x.opt);
  A.toggleTask(s, b.id, t.id, 'Léa');
  check('le technicien peut cocher une option', deniedOps('tech', diffBoat(before, b), before).length === 0);
  // en même temps le serveur passe le Paddle à 2 (op calculée sur l'ancien état)
  const srv = resaOps(before, compactResa(quay(stay('A', 48, 7 * 24, [P(2)]))));
  const merged = applyOps(applyOps(before, diffBoat(before, b), { by: 'Léa' }), srv);
  const m = merged.tasks.find((x) => x.opt);
  check('cochage du technicien gardé malgré l’actualisation simultanée', m.done === true && m.doneBy === 'Léa', JSON.stringify(m));
  check('… et le titre suit la nouvelle quantité', m.title === 'Option client : Paddle ×2', m.title);
}
);

test('options client · 7. Partage WhatsApp', () => { const { s, b } = fresh();
  refresh(s, b, quay(stay('A', 48, 7 * 24, [P(2)])));
  const txt = boatReport(b);
  check('l’option apparaît dans le partage', txt.includes('Paddle ×2'), txt.split('\n').filter((l) => /Option|Paddle/.test(l)).join(' | '));
}
);

const head = (b) => { const d = b.returnDraft?.stay || {}; return `dossier=${d.dossier || '—'} client=${d.client || '—'} skipper=${d.skipper || '—'} séjour=${d.dep ? 'oui' : '—'}→${d.ret ? 'oui' : '—'} options=${(d.options || []).map((o) => o.label).join('+') || '—'}`; };
const full = (b, dossier, client = 'Durand') => b.returnDraft?.stay?.dossier === dossier && b.returnDraft.stay.client === client && !!b.returnDraft.stay.dep && !!b.returnDraft.stay.ret;
const stayX = (dossier, depH, retH, options = [], { base = 'Le Marin', client = 'Durand', mode = 'bareboat', skipper = '' } = {}) => ({ dossier, mode, depart: { date: iso(depH), base }, retour: { date: iso(retH), base: 'Le Marin' }, chef_de_bord: { nom: client }, ...(skipper ? { skipper: { nom: skipper } } : {}), options });
const run = (label, fn) => test(`feuille retour pré-remplie · ${label}`, fn);

run('1. Départ signalé à l’heure, feuille commencée au retour', () => { const { s, b } = fresh();
  const A1 = stayX('2026-5955', 1, 7 * 24, [P(2)]);
  refresh(null, b, quay(A1)); A.confirmDeparture(s, b.id); refresh(null, b, sea(A1));
  A.startReturnSheet(s, b.id, 'Yann'); check('dossier, client, dates, options', full(b, '2026-5955') && b.returnDraft.stay.options.length === 1, head(b)); });

run('2. Avec skipper (et skipper « à attribuer »)', () => { const { s, b } = fresh();
  const A1 = stayX('S1', 1, 7 * 24, [], { mode: 'skipper', skipper: 'Paul' });
  refresh(null, b, quay(A1)); A.confirmDeparture(s, b.id); A.startReturnSheet(s, b.id);
  check('skipper repris', b.returnDraft.stay.skipper === 'Paul', head(b));
  const { s: s2, b: b2 } = fresh(); const A2 = stayX('S2', 1, 7 * 24, [], { mode: 'skipper' });
  refresh(null, b2, quay(A2)); A.confirmDeparture(s2, b2.id); A.startReturnSheet(s2, b2.id);
  check('skipper « à attribuer » → vide', b2.returnDraft.stay.skipper === '', head(b2)); });

run('3. Départ signalé en retard (réservations déjà basculées)', () => { const { s, b } = fresh();
  const A1 = stayX('L1', -5, 7 * 24, [P()]), B1 = stayX('L2', 10 * 24, 17 * 24, [], { client: 'Martin' });
  refresh(null, b, quay({ ...A1, depart: { date: iso(1), base: 'Le Marin' } })); refresh(null, b, sea(A1, B1));
  A.confirmDeparture(s, b.id); A.startReturnSheet(s, b.id);
  check('location qui est partie (pas la suivante)', full(b, 'L1'), head(b)); });

run('4. Départ signalé bien en avance (plus de 36 h avant la date des réservations)', () => { const { s, b } = fresh();
  const A1 = stayX('E1', 60, 9 * 24, [P()]);
  refresh(null, b, quay(A1)); A.confirmDeparture(s, b.id);
  A.startReturnSheet(s, b.id); check('vide tant que les réservations ne savent rien', !b.returnDraft.stay.dossier, head(b));
  refresh(null, b, sea(A1)); check('rempli à l’actualisation suivante', full(b, 'E1'), head(b)); });

run('5. Réservations actualisées pendant la location, feuille commencée après', () => { const { s, b } = fresh();
  const A1 = stayX('R1', 60, 9 * 24, [P()]);
  refresh(null, b, quay(A1)); A.confirmDeparture(s, b.id); // séjour inconnu au départ
  refresh(null, b, sea(A1)); A.startReturnSheet(s, b.id);
  check('rempli grâce à l’actualisation', full(b, 'R1'), head(b)); });

run('6. Feuille commencée AVANT que les réservations connaissent le séjour', () => { const { s, b } = fresh();
  const A1 = stayX('R2', 60, 9 * 24, [P()]);
  refresh(null, b, quay(A1)); A.confirmDeparture(s, b.id); A.startReturnSheet(s, b.id);
  refresh(null, b, sea(A1));
  check('feuille complétée par l’actualisation suivante', full(b, 'R2'), head(b)); });

run('7. Retour en avance : les réservations ne disent plus « en mer »', () => { const { s, b } = fresh();
  const A1 = stayX('T1', 1, 3 * 24, [P()]);
  refresh(null, b, quay(A1)); A.confirmDeparture(s, b.id); refresh(null, b, quay(stayX('T2', 5 * 24, 9 * 24, [], { client: 'Martin' })));
  A.startReturnSheet(s, b.id); check('séjour gardé (T1, pas T2)', full(b, 'T1'), head(b)); });

run('8. Location au départ de Guadeloupe (convoyage aller)', () => { const { s, b } = fresh();
  const G = stayX('G1', 72, 10 * 24, [P()], { base: 'Marina Bas-du-Fort', client: 'Lebon' });
  refresh(null, b, quay(G)); A.confirmDeparture(s, b.id); refresh(null, b, sea(G)); A.startReturnSheet(s, b.id);
  check('client de Guadeloupe, sans options', full(b, 'G1', 'Lebon') && b.returnDraft.stay.options.length === 0, head(b)); });

run('9. Bateau sans réservations (pas dans l’API)', () => { const { s, b } = fresh();
  A.confirmDeparture(s, b.id); A.startReturnSheet(s, b.id);
  check('feuille vide, à remplir à la main', !b.returnDraft.stay.dossier, head(b));
  A.setSheetText(s, b.id, 'stay.dossier', '1234'); A.setSheetText(s, b.id, 'stay.client', 'Dupont');
  check('saisie à la main gardée', b.returnDraft.stay.dossier === '1234' && b.returnDraft.stay.client === 'Dupont'); });

run('10. Saisie à la main puis actualisation', () => { const { s, b } = fresh();
  const A1 = stayX('M1', 60, 9 * 24);
  refresh(null, b, quay(A1)); A.confirmDeparture(s, b.id); A.startReturnSheet(s, b.id);
  A.setSheetText(s, b.id, 'stay.dossier', '9999');
  refresh(null, b, sea(A1)); check('la saisie à la main n’est pas écrasée', b.returnDraft.stay.dossier === '9999', head(b)); });

run('11. Location précédente pas mélangée', () => { const { s, b } = fresh();
  const A1 = stayX('P1', 1, 3 * 24, [P()]);
  refresh(null, b, quay(A1)); A.confirmDeparture(s, b.id); A.startReturnSheet(s, b.id);
  for (const sec of A.draftSheet(s, b.returnDraft)) for (const it of sec.items) A.setSheetValue(s, b.id, it.id, it.kind === 'mix' ? 'ok' : 'ok');
  A.validateReturnSheet(s, b.id, 'Yann');
  const B1 = stayX('P2', 200, 300); refresh(null, b, quay(B1)); A.confirmDeparture(s, b.id); A.startReturnSheet(s, b.id);
  check('nouveau départ hors 36 h : pas le client P1', b.returnDraft.stay.dossier !== 'P1', head(b)); });
