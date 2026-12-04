import { esc, fmtWDT, fmtDT, fmtD, plural, parseLocal, utcLabel, startOfDay, addDays, fmtMonth, norm } from '../util.js';
import {
  boatStats, boatStatus, maintCounts, missingDates, fleetStats, FILTERS, matchFilter, pendingObs, sortBoats, nextDepartures,
  baseLabel, BASES, pinnedEvents, isTight, inMartinique, baseNow, signalDue,
} from '../model.js';
import { ic } from '../icons.js';
import { pill, bar, cd, cdRel, empty } from './common.js';
import { fleetReport, waLink } from '../whatsapp.js';

/** « Le point du jour » : départs à préparer et retours des prochains jours, chaque ligne ouvre le bateau. */
function hero(s, now, ui = {}) {
  const day0 = startOfDay(now), horizon = addDays(day0, 4);
  const dw = (d) => {
    const n = Math.round((startOfDay(d) - day0) / 864e5);
    return n < 0 ? 'En retard' : n === 0 ? 'Auj.' : n === 1 ? 'Demain' : `Dans ${n} j`;
  };
  // Seulement les bateaux de l'équipe (en Martinique) ; un bateau collé (en location, repart juste après son retour) compte aussi.
  const mine = s.boats.filter((b) => inMartinique(b));
  const conv = (b) => convDep(b);
  const deps = mine.filter((b) => b.departure && parseLocal(b.departure) < horizon && (!b.inRental || (b.returnDate && b.departure >= b.returnDate && isTight(b))))
    .map((b) => ({ b, st: boatStats(b), d: parseLocal(b.departure) })).sort((x, y) => x.d - y.d);
  const all = deps, todo = all.slice(0, 3), more = all.slice(3); // tous les départs des prochains jours, prêts compris
  const ask = s.prefs?.autoDeparture !== false;
  const rets = mine.filter((b) => b.inRental && b.returnDate && (parseLocal(b.returnDate) >= day0 || (ask && signalDue(b, now))) && parseLocal(b.returnDate) < horizon)
    .sort((x, y) => parseLocal(x.returnDate) - parseLocal(y.returnDate));
  const retsTop = rets.slice(0, 3), retsMore = rets.slice(3);
  const chip = (id, name, when, info, hot, tight) => `<button type="button" class="pj2-row ${hot ? 'hot' : ''} ${tight ? 'tight' : ''}" data-act="open" data-id="${id}"><b class="pj2-n">${esc(name)}</b><span class="pj2-w">${esc(when)}</span><span class="pj2-i">${info}</span></button>`;
  const toSignal = (b) => (ask && signalDue(b, now) ? ' <b class="pj2-due">À signaler</b>' : '');
  const dInfo = (b, st) => (ask && signalDue(b, now) === 'd' ? '<b class="pj2-due">À signaler</b>' : '') || (b.inRental
    ? `${conv(b) ? 'Convoyage ' : ''}<b class="pj2-tight">Collé</b>`
    : st.open === 0 ? `${conv(b) ? 'Convoyage ' : ''}<b class="pj2-ok">Prêt</b>`
    : [conv(b) ? 'Convoyage' : '', `${st.open} à finir${st.blocked ? ' · <i>bloquant</i>' : ''}`].filter(Boolean).join(' · '));
  const dRows = todo.map(({ b, st, d }, i) => chip(b.id, b.name, dw(d), dInfo(b, st), !b.inRental && i === 0 && d < addDays(day0, 1) && st.pct < 50, b.inRental)).join('');
  const chip2 = (id, name, when, n) => `<button type="button" class="pj2-chip" data-act="open" data-id="${id}"><b>${esc(name)}</b><span>${esc(when)}</span>${n != null ? `<i>${n}</i>` : ''}</button>`;
  const block = (list, noun, chipsHtml) => (list.length ? `<button type="button" class="pj2-more" data-act="pjMore" aria-expanded="${!!ui.pjAll}">${ui.pjAll ? 'Réduire' : `+ ${list.length} autre${list.length > 1 ? 's' : ''} ${noun}${list.length > 1 ? 's' : ''}`}</button>${ui.pjAll ? `<div class="pj2-chips">${chipsHtml}</div>` : ''}` : '');
  const dMore = block(more, 'départ', more.map(({ b, st, d }) => chip2(b.id, b.name, dw(d), b.inRental || !st.open ? null : st.open)).join(''));
  const rMore = block(retsMore, 'retour', retsMore.map((b) => chip2(b.id, b.name, dw(parseLocal(b.returnDate)))).join(''));
  const rRows = retsTop.map((b) => chip(b.id, b.name, dw(parseLocal(b.returnDate)), `retour${toSignal(b)}`)).join('');
  return `<section class="hero pj2"><h2>Le point du jour <span>· ${esc(fmtWDT(now).split(',')[0])}</span></h2>
    <div class="pj2-grid"><div><h3>${ic('boat')} Départs</h3>${dRows || '<p class="mut small">Aucun départ prévu</p>'}${dMore}</div>
    <div><h3>${ic('left')} Retours</h3>${rRows || '<p class="mut small">Aucun retour prévu</p>'}${rMore}</div></div></section>`;
}

function kpis(f, ui) {
  const k = (key, icn, n, label, sub, tone = '') => `<button type="button" class="kpi ${tone} ${ui.filter === key ? 'on' : ''}" data-act="filter" data-v="${key}">
    <span class="kico">${ic(icn)}</span><span class="kbody"><b class="mono">${n}</b><span>${label}</span>${sub ? `<em>${sub}</em>` : ''}</span></button>`;
  return `<section class="kpis" aria-label="Indicateurs">
    ${k('all', 'boat', f.count, 'Bateaux suivis', f.rental ? `${f.rental} en location` : '')}
    ${k('obs', 'list', f.obsOpen, 'Observations à traiter', 'hors tâches habituelles')}
    ${k('blocked', 'flag', f.blocked, f.blocked > 1 ? 'Tâches bloquantes' : 'Tâche bloquante', f.blockedBoats ? `${plural(f.blockedBoats, 'bateau', 'bateaux')} concerné${f.blockedBoats > 1 ? 's' : ''}` : '', f.blocked ? 'bad' : '')}
    ${k('late', 'tool', f.late, 'Entretiens en retard', f.missing ? `${f.missing} date${f.missing > 1 ? 's' : ''} à renseigner` : '', f.late ? 'warn' : '')}
  </section>`;
}

// Logo du chantier sur la carte : Lagoon pour Fakarava, Ios et Myst, Fountaine Pajot pour les autres.
const NOT_FP = new Set(['fakarava', 'ios', 'myst']);
const isFP = (b) => !NOT_FP.has(norm(b.name).trim());

/** Le prochain départ est un convoyage (d'après les réservations, date non modifiée à la main). */
const convDep = (b) => b.resa?.homeDepType === 'convoyage' && !!b.departure && b.departure.slice(0, 10) === String(b.resa.homeDep || '').slice(0, 10);
function card(b, now, s) {
  const st = boatStats(b), stt = boatStatus(b), mc = maintCounts(b, now), miss = missingDates(b, now);
  const dep = !b.inRental && parseLocal(b.departure);
  // l'essentiel, en haut : où en est la préparation, ce qu'il reste à traiter
  const key = [];
  const due = s?.prefs?.autoDeparture !== false ? signalDue(b, now) : '';
  if (!b.inRental) {
    key.push(st.obsOpen ? `<span class="kchip warn">${ic('tool')} ${plural(st.obsOpen, 'observation', 'observations')} à traiter</span>` : `<span class="kchip ok">${ic('check')} Aucune observation</span>`);
    if (st.blocked) key.push(`<span class="kchip bad">${ic('flag')} ${plural(st.blocked, 'bloquant', 'bloquants')}</span>`);
    if (st.optOpen) key.push(`<span class="kchip opt">${ic('bag')} ${plural(st.optOpen, 'option', 'options')} à embarquer</span>`);
  } else {
    const n = pendingObs(b).length;
    key.push(n ? `<span class="kchip rent">${ic('tool')} ${n} à reprendre au retour</span>` : `<span class="kchip calm">Rien à reprendre au retour</span>`);
  }
  const minor = [];
  if (mc.late) minor.push(`<button type="button" class="chipbtn t-warn" data-act="open" data-id="${b.id}" data-tab="maint">${ic('tool')} ${plural(mc.late, 'entretien en retard', 'entretiens en retard')}</button>`);
  if (miss) minor.push(`<button type="button" class="chipbtn t-mut" data-act="open" data-id="${b.id}" data-tab="maint">${plural(miss, 'date à renseigner', 'dates à renseigner')}</button>`);
  const sea = b.inRental || !!stt.resa;
  const prep = sea ? '' : `<div class="prep"><div class="row between"><span class="pcount mono">${st.done}/${st.total} tâches</span><b class="mono">${st.pct} %</b></div>${bar(st.pct, st.blocked ? 'bad' : st.open ? '' : 'ok')}</div>`;
  const dateStr = b.inRental ? b.returnDate : stt.resa ? b.resa.nextRet : b.departure;
  const dateTxt = dateStr
    ? `<span class="dcol"><b>${sea ? 'Retour' : convDep(b) ? 'Convoyage' : 'Départ'} ${esc(fmtWDT(dateStr))}</b><em>${cdRel(dateStr, now)}</em></span>`
    : `<span class="mut">${sea ? (b.inRental && !inMartinique(b) ? 'Retour au Marin pas encore prévu' : 'Retour à renseigner') : 'Pas de départ planifié'}</span>`;
  return `<article class="bcard ${stt.key}${inMartinique(b) ? '' : ' other'}" data-open="${b.id}">
    <header><span class="bico fp"><img src="icons/${isFP(b) ? 'fp' : 'lagoon'}-mark.png" alt="" width="28" height="28" decoding="async"></span><h3>${esc(b.name)}</h3>${pill(stt)}${isTight(b) ? `<span class="pill tight" title="Rentre le matin et repart le soir même">${ic('clock')} Collé</span>` : ''}</header>
    ${prep}
    <div class="bkey">${key.join('')}</div>
    <div class="bwhen small"><span class="dwrap">${ic('clock')} ${dateTxt}</span><label class="editdate" title="Modifier la date"><span class="vh">Modifier la date</span>${ic('edit')}<input type="datetime-local" value="${esc(dateStr || '')}" data-chg="${b.inRental ? 'ret' : 'dep'}" data-id="${b.id}" aria-label="${b.inRental ? 'Retour prévu' : 'Prochain départ'} : ${esc(b.name)}"></label></div>
    ${minor.length ? `<div class="notes small">${minor.join('')}</div>` : ''}
    <footer>
      <select class="basesel" aria-label="Base de ${esc(b.name)}" data-chg="base" data-id="${b.id}">
        <option value="">Sans base</option>${BASES.map((x) => `<option${baseNow(b) === x ? ' selected' : ''}>${x}</option>`).join('')}
      </select>
      ${stt.resa ? '<span class="small mut">En mer · d’après les réservations</span>' : `<button type="button" class="btn sm ${due ? 'pri' : b.inRental ? '' : 'ghost'}" data-act="${b.inRental ? 'retAsk' : 'depAsk'}" data-id="${b.id}">${ic(b.inRental ? 'left' : 'send')} ${b.inRental ? 'Signaler le retour' : 'Signaler le départ'}${due ? `<span class="duemark" title="Heure prévue passée">${ic('flag')}</span>` : ''}</button>`}
    </footer>
  </article>`;
}

function board(boats, now) {
  const DAYS = 21;
  const t0 = startOfDay(now);
  let head = '<span class="bh-name k">Bateau</span>';
  for (let i = 0; i < DAYS; i++) {
    const d = addDays(t0, i), w = d.getDay();
    head += `<span class="bh ${w === 0 || w === 6 ? 'we' : ''} ${i === 0 ? 'td' : ''}"><em>${i === 0 || d.getDate() === 1 ? esc(fmtMonth(d)) : ''}</em>${'dlmmjvs'[w]}<b>${d.getDate()}</b></span>`;
  }
  head += '<span class="bh-end k">Départ</span>';
  const groups = {};
  boats.forEach((b) => (groups[baseLabel(b)] ||= []).push(b));
  const order = (l) => ({ Martinique: 0, Guadeloupe: 1, 'Sans base': 9 }[l] ?? 5);
  let rows = '';
  Object.keys(groups).sort((a, b) => order(a) - order(b) || a.localeCompare(b, 'fr')).forEach((g) => {
    rows += `<div class="bgroup k">${esc(g)}</div>`;
    groups[g].forEach((b) => {
      const st = boatStats(b);
      const dep = !b.inRental && b.departure ? Math.round((startOfDay(parseLocal(b.departure)) - t0) / 864e5) : null;
      const open = b.inRental && !b.returnDate;
      const end = b.inRental ? (b.returnDate ? Math.min(DAYS - 1, Math.max(0, Math.round((startOfDay(parseLocal(b.returnDate)) - t0) / 864e5))) : DAYS - 1) : -1;
      let cells = '';
      for (let j = 0; j < DAYS; j++) {
        const w = addDays(t0, j).getDay();
        let cls = 'bc' + (w === 0 || w === 6 ? ' we' : ''), txt = '';
        if (b.inRental && j <= end) cls = 'bc rent' + (open ? ' open' : '') + (j === end && !open ? ' last' : '');
        else if (dep === j) { cls = 'bc dep'; txt = st.open; }
        cells += `<span class="${cls}">${txt}</span>`;
      }
      const tail = b.inRental ? (b.returnDate ? `retour ${esc(fmtD(b.returnDate))}` : 'retour ?') : b.departure ? esc(fmtDT(b.departure)) : '—';
      rows += `<button type="button" class="brow" data-act="open" data-id="${b.id}" aria-label="${esc(b.name)}"><span class="bn"><b>${esc(b.name)}</b><span class="mono mut">${b.inRental ? 'en location' : `${st.done}/${st.total}${st.blocked ? ` · ${st.blocked} bloq.` : ''}`}</span></span>${cells}<span class="bd mono">${tail}</span></button>`;
    });
  });
  return `<div class="board"><div class="bgrid"><div class="bhead">${head}</div>${rows}</div></div>
    <div class="legend small mut"><span><i class="sw rent"></i>en location, retour prévu</span><span><i class="sw rent open"></i>retour non renseigné</span><span><i class="sw dep"></i>départ · tâches restantes</span></div>`;
}

export function overviewView(s, ui, now = new Date()) {
  if (!s.boats.length) {
    return `<div class="page-head"><h1>Vue d’ensemble</h1></div>
      ${empty('boat', 'Aucun bateau pour l’instant', 'Importe ta sauvegarde, charge la flotte de démonstration ou ajoute un premier bateau.',
        `<div class="row center wrap gap"><button class="btn pri" data-act="goBackup">${ic('upload')} Importer une sauvegarde</button>${ui.server ? '' : `<button class="btn" data-act="demo">${ic('wave')} Charger la démo</button>`}<button class="btn" data-act="toggleAdd">${ic('plus')} Ajouter un bateau</button></div>`)}
      ${ui.add ? addForm(ui) : ''}`;
  }
  const f = fleetStats(s.boats, now, s);
  const q = norm(ui.q);
  const base = ui.base;
  const bases = [...new Set(s.boats.map(baseLabel))];
  let list = sortBoats(s.boats).filter((b) => matchFilter(b, ui.filter, now, s) && (base === 'all' || baseLabel(b) === base) && (!q || norm(b.name + ' ' + baseLabel(b)).includes(q)));
  const counts = Object.fromEntries(FILTERS.map((x) => [x.key, s.boats.filter((b) => matchFilter(b, x.key, now, s)).length]));
  const nAct = (ui.filter !== 'all' ? 1 : 0) + (base !== 'all' ? 1 : 0);
  const body = !list.length
    ? empty('search', 'Aucun bateau pour ce filtre', 'Change de filtre ou efface la recherche.', `<button class="btn" data-act="resetFilters">Tout afficher</button>`)
    : ui.filter === 'obs' ? obsOverview(list, now)
    : ui.view === 'board' ? board(list, now) : `<div class="fleet">${list.map((b) => card(b, now, s)).join('')}</div>`;
  return `<div class="page-head"><div><h1>Vue d’ensemble</h1><p class="mut">${esc(s.baseName)} · ${esc(utcLabel())}</p></div>
      <div class="row gap wrap"><a class="btn" target="_blank" rel="noopener" href="${waLink(fleetReport(s, now))}" data-act="copyWA" data-kind="fleet">${ic('send')} Point flotte WhatsApp</a>
      <button class="btn pri" data-act="toggleAdd">${ic('plus')} Ajouter un bateau</button></div></div>
    ${ui.add ? addForm(ui) : ''}
    ${hero(s, now, ui)}
    ${kpis(f, ui)}
    <section class="fleet-head">
      <div><h2>${ui.filter === 'obs' ? 'Observations à traiter' : 'La flotte'} <span class="count mono">${list.length}</span></h2><p class="mut small">${ui.filter === 'obs' ? 'Les points notés hors tâches habituelles, bateau par bateau. Coche pour les régler.' : 'Martinique d’abord (par date de départ), puis les bateaux en location, puis les autres bases.'}</p>${ui.filter === 'obs' ? `<button type="button" class="btn sm" data-act="nav" data-to="backup">${ic('file')} Rapport Excel du mois</button>` : ''}</div>
      <div class="tools">
        <div class="seg" role="group" aria-label="Affichage"><button type="button" class="${ui.view === 'cards' ? 'on' : ''}" data-act="view" data-v="cards" aria-pressed="${ui.view === 'cards'}">${ic('grid')} Cartes</button><button type="button" class="${ui.view === 'board' ? 'on' : ''}" data-act="view" data-v="board" aria-pressed="${ui.view === 'board'}">${ic('calendar')} Planning</button></div>
        ${bases.length > 1 ? `<select aria-label="Base" data-chg="baseFilter"><option value="all">Toutes les bases</option>${bases.map((x) => `<option${base === x ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select>` : ''}
        <label class="search">${ic('search')}<input type="search" placeholder="Rechercher un bateau" value="${esc(ui.q)}" data-draft="q" data-live="q" aria-label="Rechercher un bateau"></label>
        ${ui.isManager ? `<button type="button" class="btn sm resabtn" data-act="resaRefresh" title="${esc(resaWhen(s))}">${ic('undo')} Actualiser les réservations</button>` : ''}
        <button type="button" class="fbtn" data-act="fOpen" aria-haspopup="dialog">${ic('sliders')} Filtres${nAct ? ` <b>${nAct}</b>` : ''}</button>
      </div>
    </section>
    <div class="chips" role="group" aria-label="Filtres">${FILTERS.map((x) => `<button type="button" class="chip ${ui.filter === x.key ? 'on' : ''}" data-act="filter" data-v="${x.key}" aria-pressed="${ui.filter === x.key}">${x.label} <span class="mono">${counts[x.key]}</span></button>`).join('')}</div>
    ${nAct ? `<div class="actf">${ui.filter !== 'all' ? `<button type="button" class="chip on" data-act="filter" data-v="all" aria-label="Retirer le filtre">${esc(FILTERS.find((x) => x.key === ui.filter)?.label || 'Observations à traiter')} <span class="mono">${ui.filter === 'obs' ? f.obsOpen : counts[ui.filter]}</span> <span class="x" aria-hidden="true">✕</span></button>` : ''}${base !== 'all' ? `<button type="button" class="chip on" data-act="baseAll" aria-label="Retirer le filtre de base">${esc(base)} <span class="x" aria-hidden="true">✕</span></button>` : ''}</div>` : ''}
    ${body}
    ${ui.fsheet ? `<div class="fsheet-back" data-act="fClose"></div><div class="fsheet" role="dialog" aria-modal="true" aria-label="Filtrer la flotte"><div class="grab"></div><h3>Filtrer la flotte</h3>
      ${FILTERS.map((x) => `<button type="button" class="fopt ${ui.filter === x.key ? 'on' : ''}" data-act="filter" data-v="${x.key}" aria-pressed="${ui.filter === x.key}"><span class="l"><span class="r"></span>${x.label}</span><span class="mono">${counts[x.key]}</span></button>`).join('')}
      <div class="frow"><div><label>Affichage</label><div class="seg" role="group" aria-label="Affichage"><button type="button" class="${ui.view === 'cards' ? 'on' : ''}" data-act="view" data-v="cards" aria-pressed="${ui.view === 'cards'}">Cartes</button><button type="button" class="${ui.view === 'board' ? 'on' : ''}" data-act="view" data-v="board" aria-pressed="${ui.view === 'board'}">Planning</button></div></div>
      ${bases.length > 1 ? `<div><label>Base</label><select aria-label="Base" data-chg="baseFilter"><option value="all">Toutes les bases</option>${bases.map((x) => `<option${base === x ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select></div>` : ''}</div>
      <button type="button" class="fgo" data-act="fClose">Voir ${plural(list.length, 'bateau', 'bateaux')}</button></div>` : ''}`;
}


/** Clic sur « Observations à traiter » : les problèmes de chaque bateau, regroupés, plutôt que les cartes. */
function obsOverview(boats, now) {
  const rows = boats.map((b) => ({ b, items: b.tasks.filter((t) => !t.template && !t.opt && !t.done).sort((x, y) => (y.blocked ? 1 : 0) - (x.blocked ? 1 : 0)) }))
    .filter((r) => r.items.length);
  if (!rows.length) return empty('check', 'Aucune observation à traiter', 'Tout ce qui a été noté est réglé.');
  return `<div class="obsgrid">${rows.map(({ b, items }) => {
    const st = boatStatus(b), nb = items.filter((t) => t.blocked).length;
    return `<article class="panel obscard ${nb ? 'has-block' : ''}">
      <header><div class="grow"><h3><a href="#/boat/${b.id}/prep" data-act="open" data-id="${b.id}">${esc(b.name)}</a></h3>
        <p class="mut small">${b.departure ? `${ic('clock')} Départ ${esc(fmtDT(b.departure))} · ${cd(b.departure, now)}` : 'Pas de départ planifié'}</p></div>
        ${pill(st)}</header>
      <p class="small mut"><b class="${nb ? 't-bad' : ''}">${plural(items.length, 'observation', 'observations')}</b>${nb ? ` dont ${plural(nb, 'bloquante', 'bloquantes')}` : ''}</p>
      <ul class="obslist">${items.map((t) => `<li class="${t.blocked ? 'blocked' : ''}"><button type="button" class="chk" role="checkbox" aria-checked="false" aria-label="${esc(t.title)}" data-act="tgl" data-id="${b.id}" data-tid="${t.id}" data-fk="tgl-${t.id}">${ic('check')}</button><span>${esc(t.title)}${t.blocked ? ' <em class="t-bad">bloquant</em>' : ''}${t.bill ? ' <em class="t-bill">à refacturer</em>' : ''}${t.origin ? `<small class="mut"> · notée le ${esc(fmtD(t.origin))}</small>` : ''}</span></li>`).join('')}</ul>
      <footer><button type="button" class="btn sm" data-act="open" data-id="${b.id}">Ouvrir le bateau ${ic("right")}</button></footer></article>`;
  }).join('')}</div>`;
}

export function addForm(ui) {
  return `<form class="panel formrow" data-form="addBoat"><h3>Nouveau bateau</h3>
    <div class="grid3">
      <div class="fld"><label class="k" for="nb-name">Nom</label><input id="nb-name" name="name" required autocomplete="off" data-draft="nb-name"></div>
      <div class="fld"><label class="k" for="nb-model">Modèle</label><input id="nb-model" name="model" value="Catamaran de location" data-draft="nb-model"></div>
      <div class="fld"><label class="k" for="nb-base">Base</label><select id="nb-base" name="base" data-draft="nb-base"><option value="">Sans base</option>${BASES.map((x) => `<option>${x}</option>`).join('')}</select></div>
    </div>
    <div class="row gap"><button class="btn pri" type="submit">Créer le bateau</button><button class="btn" type="button" data-act="toggleAdd">Annuler</button></div></form>`;
}

/** Dernière récupération des réservations (la plus récente des bateaux), pour l'info-bulle du bouton. */
function resaWhen(s) {
  const at = s.boats.map((b) => b.resa?.at || '').sort().pop();
  return at ? `Actualiser les réservations · dernière mise à jour ${fmtDT(at)}` : 'Récupérer les réservations maintenant';
}
