// Page « Petits travaux » : tous les points de l'état des bateaux de la flotte, pour organiser les journées calmes.
import { esc, plural } from '../util.js';
import { sortBoats, baseLabel } from '../model.js';
import { condRow, condSheet } from './boat.js';
import { empty } from './common.js';

const menuSheet = (s, cid) => { const b = s.boats.find((x) => (x.condition || []).some((c) => c.id === cid)); return b ? condSheet(b, cid) : ''; };
export function etatView(s, ui) {
  const rows = sortBoats(s.boats).map((b) => ({ b, items: (b.condition || []).filter((c) => !c.done).sort((x, y) => String(x.origin || x.at).localeCompare(String(y.origin || y.at))) })).filter((x) => x.items.length);
  const n = rows.reduce((a, x) => a + x.items.length, 0);
  const m = ui.condMenu || null;
  return `<div class="page-head"><div><h1>Petits travaux</h1><p class="mut">${n ? `${plural(n, 'point', 'points')} sur ${plural(rows.length, 'bateau', 'bateaux')}, à faire quand on a le temps.` : 'Aucun point noté.'}</p></div></div>
    ${rows.length ? `<div class="etatgrid">${rows.map(({ b, items }) => `<section class="panel"><div class="phead"><h3><button type="button" class="linklike" data-act="open" data-id="${b.id}" data-tab="etat">${esc(b.name)}</button></h3><span class="count mono">${items.length}</span></div>
      <p class="mut small">${esc(baseLabel(b))}</p><ul class="tasks">${items.map((c) => condRow(b, c, m, ui.editCond)).join('')}</ul></section>`).join('')}</div>`
    : `<section class="panel">${empty('check', 'Rien à signaler', 'Les points notés dans l’onglet « État » de chaque bateau apparaissent ici.')}</section>`}
    ${m ? menuSheet(s, m) : ''}`;
}
