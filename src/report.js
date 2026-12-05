// Rapport mensuel des observations (Excel) : une feuille de synthèse, puis une feuille par bateau.
// Le mois d'une observation est celui de son constat. À refacturer en évidence, le reste plus discret.
import { buildXlsx, sheetName } from './xlsx.js';
import { observationsOf, obsState, baseLabel, sortBoats, shortDossier } from './model.js';
import { todayStr } from './util.js';

const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
export const monthLabel = (ym) => (/^\d{4}-\d{2}$/.test(ym || '') ? `${MONTHS[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}` : '');
const localDay = (iso) => { const d = iso ? new Date(iso) : null; return d && !Number.isNaN(d.getTime()) ? todayStr(d) : ''; };
/** Observations du rapport : sans les options client (matériel à embarquer, pas des observations). */
const obsOf = (b) => observationsOf(b).filter((o) => !o.opt);
/** Jour de constat (ou de règlement s'il manque). */
const seenDay = (o) => o.origin || localDay(o.doneAt) || '';
const n1 = (x) => String(Math.round(x * 100) / 100).replace('.', ',');
const hoursOf = (o) => { const v = Number(o.hours); return Number.isFinite(v) && v > 0 ? v : 0; };

/** Observations du mois, par bateau (bateaux sans observation inclus). */
export function monthData(s, month, boat = 'all') {
  return sortBoats(s.boats).filter((b) => boat === 'all' || b.id === boat).map((b) => {
    const items = obsOf(b).filter((o) => seenDay(o).slice(0, 7) === month)
      .sort((x, y) => seenDay(x).localeCompare(seenDay(y)) || x.title.localeCompare(y.title, 'fr'));
    const bill = items.filter((o) => o.bill);
    return {
      b, items, bill, basic: items.filter((o) => !o.bill),
      done: items.filter((o) => o.done).length,
      billed: bill.filter((o) => o.billed).length,
      hours: bill.reduce((a, o) => a + hoursOf(o), 0),
    };
  });
}

/** Mois proposés : ceux qui ont des observations, plus le mois en cours, du plus récent au plus ancien. */
export function monthsAvailable(s, now = new Date()) {
  const set = new Set([todayStr(now).slice(0, 7)]);
  s.boats.forEach((b) => obsOf(b).forEach((o) => { const d = seenDay(o); if (d) set.add(d.slice(0, 7)); }));
  return [...set].sort().reverse();
}

export function monthTotals(s, month, boat = 'all') {
  const d = monthData(s, month, boat);
  return {
    obs: d.reduce((a, x) => a + x.items.length, 0),
    bill: d.reduce((a, x) => a + x.bill.length, 0),
    billed: d.reduce((a, x) => a + x.billed, 0),
    hours: d.reduce((a, x) => a + x.hours, 0),
    boats: d.filter((x) => x.items.length).length,
  };
}

// ---- styles ----------------------------------------------------------------
const NAVY = '0C2B3D', INK = '1F2D38', MUT = '6B7C88', SOFT = '8A99A5', VIOLET = '6A3DB8', VBG = 'F3EDFD', VBG2 = 'FBF9FF', VLINE = 'DCCDF6',
  GREEN = '12804F', GBG = 'DDF3E8', ORANGE = 'B4410F', OBG = 'FFEBDD', GREY = 'EEF3F6', LINE = 'E3EAEF';
const STYLES = {
  title: { font: { b: true, sz: 18, color: NAVY } },
  sub: { font: { sz: 10, color: MUT } },
  summary: { font: { sz: 10.5, color: INK }, align: { wrap: true } },
  bYes: { fill: GBG, border: 'all', borderColor: VLINE, font: { b: true, color: GREEN }, align: { h: 'center', v: 'top', wrap: true } },
  bTodo: { fill: 'FFE3E5', border: 'all', borderColor: VLINE, font: { b: true, color: 'C7283A' }, align: { h: 'center', v: 'top', wrap: true } },
  totLbl: { font: { b: true, color: VIOLET }, align: { h: 'right' } },
  totNum: { font: { b: true, color: VIOLET, sz: 11 }, fill: VBG, numFmt: '0.0#', align: { h: 'center' }, border: 'all', borderColor: VLINE },
  // synthèse
  sHdr: { font: { b: true, sz: 9.5, color: 'FFFFFF' }, fill: NAVY, align: { h: 'center', wrap: true } },
  sHdrL: { font: { b: true, sz: 9.5, color: 'FFFFFF' }, fill: NAVY, align: { wrap: true, indent: 1 } },
  sHdrBill: { font: { b: true, sz: 9.5, color: 'FFFFFF' }, fill: VIOLET, align: { h: 'center', wrap: true } },
  sName: { font: { b: true, color: '1C69B4' }, border: 'bottom', borderColor: LINE, align: { indent: 1 } },
  sNameZ: { font: { color: SOFT }, border: 'bottom', borderColor: LINE, align: { indent: 1 } },
  sTxt: { font: { color: MUT }, border: 'bottom', borderColor: LINE },
  sNum: { border: 'bottom', borderColor: LINE, align: { h: 'center' } },
  sZero: { font: { color: 'B8C4CC' }, border: 'bottom', borderColor: LINE, align: { h: 'center' } },
  sBill: { font: { b: true, color: VIOLET }, fill: VBG, border: 'bottom', borderColor: VLINE, align: { h: 'center' } },
  sBillH: { font: { b: true, color: VIOLET }, fill: VBG, border: 'bottom', borderColor: VLINE, numFmt: '0.0#', align: { h: 'center' } },
  sTodo: { font: { b: true, color: ORANGE }, border: 'bottom', borderColor: LINE, align: { h: 'center' } },
  sTotL: { font: { b: true, color: NAVY }, fill: GREY, border: 'top', borderColor: NAVY, align: { indent: 1 } },
  sTot: { font: { b: true, color: NAVY }, fill: GREY, border: 'top', borderColor: NAVY, align: { h: 'center' } },
  sTotH: { font: { b: true, color: NAVY }, fill: GREY, border: 'top', borderColor: NAVY, numFmt: '0.0#', align: { h: 'center' } },
  // feuille d'un bateau : une location par bloc
  locHdr: { font: { b: true, sz: 10.5, color: NAVY }, fill: 'E4ECF2', border: 'top', borderColor: '9FB3C2', align: { indent: 1 } },
  aTitle: { border: 'bottom', borderColor: LINE, align: { v: 'top', wrap: true }, font: { b: true, color: INK } },
  aTxt: { border: 'bottom', borderColor: LINE, align: { v: 'top', wrap: true }, font: { color: INK } },
  aDate: { border: 'bottom', borderColor: LINE, numFmt: 'dd/mm/yyyy', align: { h: 'center', v: 'top' }, font: { color: INK } },
  aDone: { border: 'bottom', borderColor: LINE, align: { h: 'center', v: 'top' }, font: { b: true, color: GREEN } },
  aOpen: { border: 'bottom', borderColor: LINE, align: { h: 'center', v: 'top' }, font: { b: true, color: ORANGE } },
  aBill: { fill: VBG, border: 'bottom', borderColor: VLINE, align: { h: 'center', v: 'top' }, font: { b: true, color: VIOLET } },
  aBillN: { fill: VBG, border: 'bottom', borderColor: VLINE, numFmt: '0.0#', align: { h: 'center', v: 'top' }, font: { b: true, color: VIOLET } },
  aBillT: { fill: VBG, border: 'bottom', borderColor: VLINE, align: { v: 'top', wrap: true }, font: { color: INK } },
  aNone: { border: 'bottom', borderColor: LINE, align: { h: 'center', v: 'top' }, font: { color: 'C3CDD4' } },
  hdrA: { font: { b: true, sz: 9, color: 'FFFFFF' }, fill: NAVY, align: { wrap: true, v: 'center' } },
  hdrAC: { font: { b: true, sz: 9, color: 'FFFFFF' }, fill: NAVY, align: { h: 'center', wrap: true, v: 'center' } },
  hdrAB: { font: { b: true, sz: 9, color: 'FFFFFF' }, fill: VIOLET, align: { h: 'center', wrap: true, v: 'center' } },
  legendBill: { font: { b: true, color: VIOLET }, fill: VBG, align: { indent: 1 } },
  legendBasic: { font: { color: MUT }, fill: GREY, align: { indent: 1 } },
};

const C = (v, s, x = {}) => ({ v, s, ...x });
/** Une location (n° de dossier) par bloc, dans l'ordre des dates ; sans dossier à la fin. */
function byDossier(items) {
  const groups = [];
  items.forEach((o) => { const k = o.dossier || ''; let g = groups.find((y) => y.k === k); if (!g) groups.push(g = { k, items: [] }); g.items.push(o); });
  return groups.sort((g1, g2) => (g1.k ? 0 : 1) - (g2.k ? 0 : 1));
}

const D = (day, s) => (day ? { date: day, s } : { v: '', s });

/** Feuille d'un bateau : un seul tableau, une location (n° de dossier) par bloc ; colonnes violettes remplies pour ce qui est à refacturer. */
function boatSheet(name, x, month, baseName, today) {
  const rows = [], merges = [];
  const add = (cells, ht) => { rows.push({ cells, ht }); return rows.length; };
  const span = (r, a = 'A', z = 'H') => merges.push(`${a}${r}:${z}${r}`);
  span(add([C(x.b.name, 'title')], 32));
  span(add([C(`Observations ${/^[aeiouyéè]/.test(monthLabel(month)) ? 'd’' : 'de '}${monthLabel(month)} · ${baseLabel(x.b)}${x.b.model ? ' · ' + x.b.model : ''} · ${baseName} · exporté le ${today}`, 'sub')], 18));
  const parts = [`${x.items.length} observation${x.items.length > 1 ? 's' : ''}`, `${x.done} réglée${x.done > 1 ? 's' : ''}`];
  if (x.bill.length) parts.push(`${x.bill.length} à refacturer${x.hours ? ` (${n1(x.hours)} h)` : ''}`, `${x.billed} refacturée${x.billed > 1 ? 's' : ''} au client`);
  span(add([C(parts.join('   ·   '), 'summary')], 20));
  add([], 10);
  add([C('Constatée le', 'hdrAC'), C('Observation', 'hdrA'), C('Statut', 'hdrAC'), C('Réglée le', 'hdrAC'), C('À refacturer', 'hdrAB'), C('Heures', 'hdrAB'), C('Matériel', 'hdrAB'), C('Refacturé au client', 'hdrAB')], 30);
  const first = rows.length + 1;
  byDossier(x.items).forEach((g) => {
    const days = g.items.map((o) => o.origin).filter(Boolean).sort();
    const nb = g.items.filter((o) => o.bill).length;
    span(add([C(`${g.k ? `Location ${shortDossier(g.k)}` : 'Sans location'}   ·   ${g.items.length} observation${g.items.length > 1 ? 's' : ''}${nb ? `, dont ${nb} à refacturer` : ''}`, 'locHdr')], 22));
    g.items.forEach((o) => {
      const st = obsState(o), imp = o.blocked && !o.done;
      add([D(o.origin, 'aDate'), C(`${imp ? '⚠ ' : ''}${o.title}`, 'aTitle'), C(st.label, o.done ? 'aDone' : 'aOpen'), D(localDay(o.doneAt), 'aDate'),
        o.bill ? C('€ Oui', 'aBill') : C('—', 'aNone'), o.bill && hoursOf(o) ? C(hoursOf(o), 'aBillN') : C('', o.bill ? 'aBillN' : 'aNone'), C(o.bill ? o.material || '' : '', o.bill ? 'aBillT' : 'aTxt'),
        o.bill ? (o.billed ? C(`Oui${o.billedAt ? ' · ' + localDay(o.billedAt).split('-').reverse().slice(0, 2).join('/') : ''}`, 'bYes') : C('Non', 'bTodo')) : C('', 'aNone')],
      Math.max(22, 15 * Math.ceil(Math.max(o.title.length / 46, (o.material || '').length / 30, 1)) + 7));
    });
  });
  const last = rows.length;
  if (x.bill.length) { const r = add([null, null, null, null, C('Total heures', 'totLbl'), C(x.hours, 'totNum', { f: `SUM(F${first}:F${last})` })], 22); merges.push(`A${r}:D${r}`); }
  return { name, cols: [13, 50, 14, 13, 12, 9, 30, 17], rows, merges, tabColor: x.bill.length ? VIOLET : 'A9B8C2' };
}

function summarySheet(data, names, month, scope, baseName, today) {
  const rows = [], merges = [];
  const add = (cells, ht) => { rows.push({ cells, ht }); return rows.length; };
  const span = (r) => merges.push(`A${r}:I${r}`);
  span(add([C(`Observations · ${monthLabel(month).replace(/^./, (c) => c.toUpperCase())}`, 'title')], 34));
  span(add([C(`${baseName} · ${scope} · mois de constat · exporté le ${today}`, 'sub')], 18));
  add([], 10);
  add([C('Bateau', 'sHdrL'), C('Base', 'sHdr'), C('Observations', 'sHdr'), C('Réglées', 'sHdr'), C('Non réglées', 'sHdr'),
    C('À refacturer', 'sHdrBill'), C('Heures à refacturer', 'sHdrBill'), C('Refacturées au client', 'sHdrBill'), C('Reste à refacturer', 'sHdrBill')], 34);
  const first = rows.length + 1;
  data.forEach((x) => {
    const has = x.items.length > 0;
    const num = (v, st = 'sNum') => C(v, v ? st : 'sZero');
    add([C(x.b.name, has ? 'sName' : 'sNameZ', names.get(x.b.id) ? { link: `'${names.get(x.b.id).replace(/'/g, "''")}'!A1` } : {}),
      C(baseLabel(x.b), 'sTxt'), num(x.items.length), num(x.done), num(x.items.length - x.done),
      num(x.bill.length, 'sBill'), x.hours ? C(x.hours, 'sBillH') : C(0, 'sZero'), num(x.billed, 'sBill'), num(x.bill.length - x.billed, 'sTodo')], 21);
  });
  const last = rows.length;
  const sum = (col, k) => C(data.reduce((a, x) => a + k(x), 0), col === 'G' ? 'sTotH' : 'sTot', { f: `SUM(${col}${first}:${col}${last})` });
  add([C('Total', 'sTotL'), C('', 'sTot'), sum('C', (x) => x.items.length), sum('D', (x) => x.done), sum('E', (x) => x.items.length - x.done),
    sum('F', (x) => x.bill.length), sum('G', (x) => x.hours), sum('H', (x) => x.billed), sum('I', (x) => x.bill.length - x.billed)], 24);
  add([], 16);
  let r = add([C('Dans chaque feuille de bateau : une location par bloc ; en violet, ce qui est à refacturer (heures, matériel, suivi « refacturé au client »).', 'legendBill')], 20); span(r);
  r = add([C('Clique sur un nom de bateau pour ouvrir sa feuille.', 'sub')], 18); span(r);
  return { name: 'Synthèse', cols: [26, 16, 13, 11, 12, 13, 13, 14, 14], rows, merges, tabColor: NAVY };
}

/** Classeur Excel du mois. Renvoie null s'il n'y a aucune observation. */
export function monthlyReport(s, { month, boat = 'all' }, now = new Date()) {
  const data = monthData(s, month, boat);
  const withObs = data.filter((x) => x.items.length);
  if (!withObs.length) return null;
  const today = todayStr(now).split('-').reverse().join('/');
  const used = new Set(['synthèse']);
  const names = new Map();
  const boatSheets = withObs.map((x) => { const n = sheetName(x.b.name, used); names.set(x.b.id, n); return boatSheet(n, x, month, s.baseName, today); });
  const scope = boat === 'all' ? `${data.length} bateaux` : data[0].b.name;
  const ordered = boat === 'all' ? [...withObs, ...data.filter((x) => !x.items.length)] : withObs;
  const sheets = [summarySheet(ordered, names, month, scope, s.baseName, today), ...boatSheets];
  const bytes = buildXlsx({ sheets, styles: STYLES, title: `Observations ${monthLabel(month)}` });
  return { bytes, sheets: sheets.length, count: withObs.reduce((a, x) => a + x.items.length, 0) };
}
