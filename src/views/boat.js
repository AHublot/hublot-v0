import { esc, fmtD, fmtDT, fmtWDT, plural, parseLocal } from '../util.js';
import {
  boatStats, boatStatus, maintStatus, maintCounts, manualBase, resaPlace, placeBase, STARLINK_TYPES, engItems, engCounter, engineModelOf, engConf, engRecord, baseLabel, tplsOf, pinnedEvents, latestHours,
  observationsOf, obsState, BASES, CATEGORIES, INTERVALS, TPL_CATS, TPL_OTHER, tplCatOf,
  pendingObs, crewOf, resaStay, isTight, resaMismatch, shortDossier, optsOf, optLabel,
  isLater,
} from '../model.js';
import { returnPlan } from '../actions.js';
import { ic } from '../icons.js';
import { remote } from '../remote.js';
import { qrSvg, wifiQrText } from '../qr.js';
import { pill, bar, cd, cdRel, empty } from './common.js';
import { boatReport, waLink } from '../whatsapp.js';
import { voiceSupported } from '../voice.js';

const billedBox = (b, t) => `<label class="ck billedck ${t.billed ? 'on' : ''}"><input type="checkbox" data-chg="billed" data-id="${b.id}" data-tid="${t.id}" id="bld-${t.id}" ${t.billed ? 'checked' : ''}> Refacturé au client</label>`;
const hrs = (v) => `${String(v).replace('.', ',')} h`;
/** « À refacturer · 1,5 h · Joint et colle » */
const billText = (t) => ['À refacturer', t.hours ? hrs(t.hours) : '', t.material || ''].filter(Boolean).map(esc).join(' · ');

export const TABS = [
  ['prep', 'Préparation', 'list'], ['maint', 'Entretiens', 'tool'],
  ['etat', 'État', 'state'], ['archives', 'Archives & suivi', 'history'], ['starlink', 'Starlink', 'sat'], ['reglages', 'Réglages', 'sliders'],
];

const isEngineCheck = (t) => /entretien (du |des )?moteurs?/i.test(String(t.template || ''));
/** Relevé moteur saisi directement sur la tâche « Vérifier l’entretien moteur » (met à jour l'onglet Entretiens). */
function engineHoursRow(b) {
  const f = (k, label) => `<label class="bh"><span>${label}</span><input inputmode="decimal" value="${esc(String(b.hours?.[k] ?? '').replace('.', ','))}" placeholder="0" aria-label="Heures moteur ${label}" data-chg="hours" data-id="${b.id}" data-f="${k}" id="th${k}-${b.id}"><span>h</span></label>`;
  return `<div class="billf enghrs">${f('port', 'Bâbord')}${f('stbd', 'Tribord')}</div>`;
}

let editingTask = null; // observation en cours de modification (ui.editTask)
let menuTask = null; // tâche dont le menu « ••• » est ouvert (ui.taskMenu)
function taskRow(b, t, { edit = false, pending = false } = {}) {
  const meta = [];
  const canEdit = !t.template && !t.opt;
  const editing = canEdit && editingTask === t.id;
  const imp = t.blocked && !t.done ? `<b class="t-bad imp" title="Importante" aria-label="Importante">${ic('alert')}</b>` : '';
  if (t.engDue) meta.push(`<b class="t-eng" title="Une fois cochée, l’entretien est noté au compteur actuel">${ic('engine')} Entretien moteur</b>`);
  if (t.bill) meta.push(`<b class="t-bill">${billText(t)}</b>`);
  if (t.bill && t.billed) meta.push(`<b class="t-ok">${ic('check')} Refacturé au client</b>`);
  const later = !pending && t.later && !t.done && canEdit;
  if (later) meta.push(`<b class="t-later">${ic('later')} Reportée au retour</b>`);
  if (t.carried && !t.opt) meta.push(`Reportée · depuis le ${esc(fmtD(t.origin))}`);
  else if (!t.template && !t.engDue && t.origin) meta.push(`Ajoutée le ${esc(fmtD(t.origin))}${t.addedBy ? ` · ${esc(t.addedBy)}` : ''}`);
  if (t.done && t.doneAt) meta.push(`Terminée le ${esc(fmtDT(t.doneAt))}${t.doneBy ? ` · ${esc(t.doneBy)}` : ''}`);
  const chk = pending
    ? `<span class="chk off" aria-hidden="true"></span>`
    : `<button type="button" class="chk" role="checkbox" aria-checked="${!!t.done}" aria-label="${esc(t.title)}" data-act="tgl" data-id="${b.id}" data-tid="${t.id}" data-fk="tgl-${t.id}">${ic('check')}</button>`;
  const bill = !pending && !t.template && !t.opt && !t.engDue
    ? `<button type="button" class="tbtn bill ${t.bill ? 'on' : ''}" data-act="bill" data-id="${b.id}" data-tid="${t.id}" data-fk="bill-${t.id}" aria-pressed="${!!t.bill}" title="À refacturer au propriétaire">${ic('euro')}<span>Refacturer</span></button>`
    : '';
  const laterBtn = !pending && canEdit && !t.done && !t.engDue
    ? `<button type="button" class="tbtn" data-act="later" data-id="${b.id}" data-tid="${t.id}" data-fk="later-${t.id}" aria-pressed="${!!t.later}" title="${t.later ? 'Remettre dans la préparation' : 'Ne compte plus dans la préparation ; à reprendre au prochain retour'}">${ic(t.later ? 'undo' : 'later')}<span>${t.later ? 'Remettre' : 'Reporter'}</span></button>`
    : '';
  return `<li class="task ${later ? 'later' : ''} ${editing ? 'editing' : ''} ${t.done ? 'done' : ''} ${t.blocked && !t.done ? 'blocked' : ''} ${t.bill ? 'billed' : ''}">${chk}
    <div class="tbody">${editing
      ? `<form class="tedit" data-form="tRename" data-id="${b.id}" data-tid="${t.id}"><input name="title" value="${esc(t.title)}" data-draft="te-${t.id}" aria-label="Modifier l’observation" autocomplete="off" autofocus><div class="row gap"><button type="submit" class="btn pri sm">Enregistrer</button><button type="button" class="btn sm" data-act="tEditNo">Annuler</button></div></form>`
      : `<div class="ttl">${esc(t.opt ? optLabel(t) : t.title)}${canEdit ? `<button type="button" class="ttl-ed" title="Modifier le texte" data-act="tEdit" data-id="${b.id}" data-tid="${t.id}" aria-label="Modifier : ${esc(t.title)}">${ic('edit')}</button>` : ''}</div>`}${meta.length || imp ? `<div class="tmeta">${imp}${meta.join('<span>·</span>')}</div>` : ''}
      ${!pending && isEngineCheck(t) ? engineHoursRow(b) : ''}
      ${t.bill && !pending ? `<div class="billf"><label class="bh"><input inputmode="decimal" value="${esc(String(t.hours || '').replace('.', ','))}" placeholder="0" aria-label="Heures à refacturer : ${esc(t.title)}" data-chg="billf" data-f="hours" data-id="${b.id}" data-tid="${t.id}" id="hrs-${t.id}"><span>h</span></label>
        <input class="bm" value="${esc(t.material || '')}" placeholder="Matériel utilisé" aria-label="Matériel à refacturer : ${esc(t.title)}" data-chg="billf" data-f="material" data-id="${b.id}" data-tid="${t.id}" id="mat-${t.id}" autocomplete="off">
        ${billedBox(b, t)}</div>` : ''}</div>
    ${laterBtn}${bill}${pending ? '' : `<button type="button" class="tbtn ${t.blocked ? 'on' : ''}" data-act="blk" data-id="${b.id}" data-tid="${t.id}" data-fk="blk-${t.id}" aria-pressed="${!!t.blocked}" title="Importante : en rouge, en haut de la liste">${ic('alert')}<span>Important</span></button>`}
    <button type="button" class="ibtn" data-act="${pending ? 'delp' : 'del'}" data-id="${b.id}" data-tid="${t.id}" aria-label="Retirer : ${esc(t.title)}">${ic('x')}</button>
    <button type="button" class="tmore ${menuTask === t.id ? 'on' : ''}" data-act="tMenu" data-tid="${t.id}" aria-haspopup="menu" aria-expanded="${menuTask === t.id}" aria-label="Actions : ${esc(t.title)}">${ic('more')}</button>${menuTask === t.id ? `<div class="tpop-back" data-act="tMenuNo"></div><div class="tpop" role="menu">${menuItems(b, t, pending)}</div>` : ''}</li>`;
}

/** Menu « ••• » d'une tâche (Modifier, Reporter, Refacturer, Important, Retirer) : feuille depuis le bas sur téléphone, petit menu sous le bouton sur PC. */
function menuItems(b, t, pend) {
  const canBill = !t.template && !t.opt && !t.engDue;
  const it = (act, icn, label, cls = '', on = null) => `<button type="button" class="topt ${cls}" data-act="${act}" data-menu="1" data-id="${b.id}" data-tid="${t.id}"${on == null ? '' : ` aria-pressed="${on}"`}>${ic(icn)}<span>${label}</span></button>`;
  return `${!t.template && !t.opt ? it('tEdit', 'edit', 'Modifier le texte') : ''}
    ${!pend && !t.template && !t.opt && !t.done && !t.engDue ? it('later', t.later ? 'undo' : 'later', t.later ? 'Remettre dans la préparation' : 'Reporter au prochain retour') : ''}
    ${!t.template && !t.opt && !t.done && !t.engDue ? it('toCond', 'state', 'Mettre dans l’état du bateau') : ''}
    ${canBill ? it('bill', 'euro', t.bill ? 'Ne plus refacturer' : 'Refacturer au propriétaire', t.bill ? 'on' : '', !!t.bill) : ''}
    ${pend ? '' : it('blk', 'alert', t.blocked ? 'Retirer « important »' : 'Marquer importante', t.blocked ? 'on imp' : 'imp', !!t.blocked)}
    ${it(pend ? 'delp' : 'del', 'x', t.template ? 'Retirer la tâche' : 'Supprimer l’observation', 'danger')}`;
}
function taskMenu(b, tid) {
  const pend = (b.pendingOnReturn || []).find((x) => x.id === tid);
  const t = pend || b.tasks.find((x) => x.id === tid);
  if (!t) return '';
  return `<div class="tsheet-back" data-act="tMenuNo"></div><div class="tsheet" role="dialog" aria-modal="true" aria-label="Actions sur la tâche"><div class="grab"></div>
    <p class="tsh-t">${esc(t.opt ? optLabel(t) : t.title)}</p>
    ${menuItems(b, t, pend)}
    <button type="button" class="tsh-no" data-act="tMenuNo">Annuler</button></div>`;
}

/** Tâches habituelles rangées par catégorie (ordre des catégories, puis ordre de la liste). */
function recGroups(s, b, rec) {
  const order = [...TPL_CATS, TPL_OTHER];
  const by = new Map(order.map((c) => [c, []]));
  rec.forEach((t) => by.get(tplCatOf(s, t.template))?.push(t));
  return order.filter((c) => by.get(c).length).map((c) => {
    const l = by.get(c), done = l.filter((t) => t.done).length;
    return `<div class="tcat ${done === l.length ? 'ok' : ''}"><h4><span>${esc(c)}</span><span class="mono">${done}/${l.length}</span></h4><ul class="tasks">${l.map((t) => taskRow(b, t)).join('')}</ul></div>`;
  }).join('');
}

function tplEditRow(b, title, i, n) {
  return `<li class="task edit"><span class="num mono">${i + 1}</span><div class="tbody"><div class="ttl">${esc(title)}</div></div>
    <button type="button" class="ibtn" data-act="recUp" data-id="${b.id}" data-i="${i}" aria-label="Monter" ${i ? '' : 'disabled'}>${ic('up')}</button>
    <button type="button" class="ibtn" data-act="recDn" data-id="${b.id}" data-i="${i}" aria-label="Descendre" ${i < n - 1 ? '' : 'disabled'}>${ic('down')}</button>
    <button type="button" class="ibtn" data-act="recDel" data-id="${b.id}" data-i="${i}" aria-label="Retirer de la liste">${ic('trash')}</button></li>`;
}

/** Confirmation avant de signaler un départ. */
function depConfirm(b) {
  const open = b.tasks.filter((t) => !t.done && !t.template).length;
  const tplOpen = b.tasks.filter((t) => !t.done && t.template).length;
  return `<section class="panel retconfirm" aria-label="Valider le départ"><h3>${ic('send')} Signaler le départ · ${esc(b.name)}</h3>
    <ul><li>${ic('history')}<span>La préparation en cours part dans <b>Archives &amp; suivi</b>.</span></li>
    <li>${ic('flag')}<span>${open ? `<b>${plural(open, 'observation non terminée est reportée', 'observations non terminées sont reportées')}</b> au retour.` : 'Aucune observation à reporter au retour.'}</span></li>
    ${tplOpen ? `<li>${ic('list')}<span>${plural(tplOpen, 'tâche habituelle non cochée n’est pas reportée', 'tâches habituelles non cochées ne sont pas reportées')} : elles repartent à zéro au retour.</span></li>` : ''}</ul>
    <div class="row gap wrap"><button class="btn pri" data-act="dep" data-id="${b.id}">${ic('check')} Valider le départ</button><button class="btn" data-act="confirmNo">Annuler</button></div></section>`;
}

/** Récapitulatif avant de valider un nouveau retour. */
function retConfirm(s, b) {
  const p = returnPlan(s, b);
  return `<section class="panel retconfirm" aria-label="Valider le retour"><h3>${ic('left')} Signaler le retour · ${esc(b.name)}</h3>
    <ul>
      <li>${ic('history')}<span>${p.archived ? `La préparation en cours (<b>${plural(p.archived, 'tâche', 'tâches')}</b>${p.obsDone ? `, dont ${plural(p.obsDone, 'observation réglée', 'observations réglées')}` : ''}) part dans <b>Archives &amp; suivi</b>.` : 'Rien à archiver : la préparation est vide.'}</span></li>
      <li>${ic('flag')}<span>${p.kept.length ? `<b>${plural(p.kept.length, 'observation non terminée reste', 'observations non terminées restent')}</b> dans la préparation : ${p.kept.slice(0, 4).map((t) => esc(t.title)).join(' · ')}${p.kept.length > 4 ? ` · +${p.kept.length - 4}` : ''}` : 'Aucune observation en cours à reporter.'}</span></li>
      <li>${ic('list')}<span>Les <b>${p.templates} tâches habituelles</b> repartent à zéro.</span></li>
    </ul>
    <div class="row gap wrap"><button class="btn pri" data-act="retGo" data-id="${b.id}">${ic('check')} Valider le retour</button><button class="btn" data-act="confirmNo">Annuler</button></div></section>`;
}

function header(s, b, ui, now) {
  const st = boatStats(b), stt = boatStatus(b), mc = maintCounts(b, now, s);
  const dep = !b.inRental && parseLocal(b.departure);
  const report = boatReport(b, now);
  const pins = pinnedEvents(b);
  const crew = crewOf(b);
  const techs = b.inRental ? '' : crew.length ? `<span title="Comptes qui ont coché au moins une tâche">${ic('users')} ${esc(crew.join(', '))}</span>` : '';
  return `
  <div class="crumbs"><a href="#/" data-act="nav" data-to="overview">${esc(s.baseName)}</a>${ic('chevR')}<span>${esc(b.name)}</span></div>
  <button type="button" class="back" data-act="nav" data-to="overview">${ic('left')} Toute la flotte</button>
  <div class="boat-head">
    <div><span class="eyebrow">Préparation du ${esc(fmtD(b.cycle))}</span>
      <h1>${esc(b.name)} ${pill(stt)}</h1><p class="mut">${esc(b.model || '—')} · ${esc(baseLabel(b))}</p></div>
    <div class="row gap wrap actions">
      <a class="btn acc" target="_blank" rel="noopener" href="${waLink(report)}" data-act="copyWA" data-kind="boat" data-id="${b.id}">${ic('send')} Exporter pour WhatsApp</a>
      <button class="btn icon" type="button" data-act="print" aria-label="Imprimer la feuille de préparation" title="Imprimer">${ic('print')}</button>
    </div>
  </div>
  <section class="statcard">
    <div><span class="eyebrow">${b.inRental ? 'Retour prévu' : 'Prochain départ'} · ${esc(baseLabel(b))}</span>
      ${b.inRental
        ? `<b class="sbig">${b.returnDate ? esc(fmtWDT(b.returnDate)) : 'Non renseigné'}</b><span class="mut small">${b.returnDate ? '' : 'En location depuis '}${b.returnDate ? cdRel(b.returnDate, now) : esc(fmtDT(b.lastDeparture || b.departure || ''))}</span>`
        : `<b class="sbig">${dep ? esc(fmtWDT(b.departure)) : 'À renseigner'}</b><span class="mut small">${dep ? (dep > now ? 'Dans ' + cd(b.departure, now) : 'Départ dépassé') : 'Aucune date de départ'}</span>`}
    </div>
    <div><span class="eyebrow">Avancement</span><b class="sbig mono">${b.inRental ? '—' : st.pct + ' %'}</b>
      ${b.inRental ? '<span class="mut small">Bateau en location</span>' : `${bar(st.pct, st.open ? '' : 'ok')}<span class="mut small">${st.done}/${st.total} tâches</span>`}</div>
    <div><span class="eyebrow">Points d’attention</span><b class="sbig ${st.blocked ? 't-bad' : ''}">${plural(st.blocked, 'importante', 'importantes')}</b>
      <span class="mut small">${mc.late} en retard · ${plural(mc.missing, 'date à renseigner', 'dates à renseigner')}</span></div>
  </section>
  ${resaBlock(b, ui)}
  <div class="chiprow">
    <span class="tag">${ic('pin')} ${esc(baseLabel(b))}</span>
    ${b.inRental
      ? `<button type="button" class="btn sm ${b.returnDraft ? 'pri' : ''}" data-act="retAsk" data-id="${b.id}">${ic('left')} ${b.returnDraft ? 'Reprendre la feuille retour' : 'Signaler le retour'}</button>`
      : `<button type="button" class="btn sm ghost" data-act="depAsk" data-id="${b.id}">${ic('send')} Signaler le départ</button>`}
    ${techs ? `<span class="tech">${techs}</span>` : ''}
  </div>
  ${ui.confirm === 'ret:' + b.id ? retConfirm(s, b) : ''}
  ${ui.confirm === 'dep:' + b.id ? depConfirm(b) : ''}
  ${ui.techs ? `<div class="panel techpanel">${s.team.length ? s.team.map((n) => `<label class="ck"><input type="checkbox" data-chg="tech" data-id="${b.id}" data-name="${esc(n)}" ${b.techs.includes(n) ? 'checked' : ''}> ${esc(n)}</label>`).join('') : `<span class="mut">Aucune personne dans l’équipe. <button class="linkbtn" data-act="nav" data-to="team">Ajouter des personnes</button></span>`}</div>` : ''}
  ${pins.length ? `<button type="button" class="banner" data-act="banner" aria-expanded="${!!ui.banner}">${ic('bookmark')}<span><b>À retenir</b> · ${esc(pins[0].title)}${pins.length > 1 ? ` <em>+${pins.length - 1}</em>` : ''}</span>${ic(ui.banner ? 'down' : 'chevR')}</button>
    ${ui.banner ? `<ul class="panel pinlist">${pins.map((e) => `<li><span class="mono mut">${esc(fmtD(e.date))}</span> <b>${esc(e.title)}</b>${e.details ? `<p class="mut small">${esc(e.details)}</p>` : ''}</li>`).join('')}</ul>` : ''}` : ''}
  <div class="tabs" role="tablist">${TABS.map(([k, l, i]) => `<button type="button" role="tab" id="tab-${k}" aria-selected="${ui.tab === k}" class="${ui.tab === k ? 'on' : ''}" data-act="tab" data-v="${k}">${ic(i)}<span>${l}</span>${k === 'maint' && (mc.late || mc.missing) ? `<sup class="mono ${mc.late ? 'bad' : ''}">${mc.late || mc.missing}</sup>` : ''}</button>`).join('')}</div>`;
}

// ---- Préparation ---------------------------------------------------------------
/** Options client de la prochaine location : une liste à part (préparation, observations, options). */
function optPanel(b, list, { pending = false } = {}) {
  if (!list.length) return '';
  const n = b.resa?.next, dos = list[0]?.dossier;
  const who = n && n.dossier === dos ? [`Dossier ${esc(shortDossier(dos))}`, n.client ? esc(n.client) : '', n.dep ? `départ ${esc(fmtWDT(n.dep))}` : ''].filter(Boolean).join(' · ') : (dos ? `Dossier ${esc(shortDossier(dos))}` : '');
  const left = list.filter((t) => !t.done).length;
  return `<section class="panel optpanel"><div class="phead"><h3>${ic('bag')} Options client</h3><span class="count mono">${pending ? list.length : `${left} à embarquer`}</span></div>
    <p class="mut small">${pending ? 'Pour la prochaine location : elles passeront dans la préparation au retour.' : 'À embarquer pour la prochaine location, d’après les réservations.'}${who ? `<br><b class="optwho">${who}</b>` : ''}</p>
    <ul class="tasks">${list.map((t) => taskRow(b, t, { pending })).join('')}</ul>${!pending && !left ? `<div class="okbar">${ic('check')} Toutes les options sont à bord.</div>` : ''}
  </section>`;
}
function tabPrep(s, b, ui, now) {
  const st = boatStats(b);
  const obsDraft = ui.drafts[`obs-${b.id}`] || '';
  const add = `<section class="panel addobs"><div class="ico">${ic('plus')}</div><h3>Ajouter mes observations</h3>
    <p class="mut small">Une tâche par ligne, ou séparée par un point-virgule. Commence par <code>!</code> pour la marquer importante.</p>
    <form data-form="obs" data-id="${b.id}">
      <textarea name="obs" rows="6" placeholder="Exemple :&#10;Vérifier la pompe de douche&#10;! Remplacer le feu de navigation" data-draft="obs-${b.id}" data-parse aria-label="Observations">${esc(obsDraft)}</textarea>
      <div class="row between wrap gap"><span class="small mut" data-parse-out></span>
        ${voiceSupported() ? `<button type="button" class="btn sm" data-act="voice" aria-pressed="false">${ic('mic')} Dicter</button>` : `<span class="small mut">Sur mobile, utilise le micro du clavier pour dicter.</span>`}</div>
      <button class="btn pri wide" type="submit" data-submit-label>Préparer les tâches ${ic('right')}</button>
    </form></section>`;

  if (b.inRental) {
    const p = pendingObs(b);
    return `<div class="two"><div class="col"><section class="panel"><div class="phead"><h3>À reprendre au retour</h3><span class="count mono">${p.length}</span></div>
      <p class="mut small">Le bateau est en location. Ces points seront remis dans la préparation au retour, avec les tâches habituelles.</p>
      ${p.length ? `<ul class="tasks">${p.map((t) => taskRow(b, t, { pending: true })).join('')}</ul>` : empty('check', 'Rien en attente', 'Ajoute ici ce qu’il faudra regarder au retour.')}
      <div class="row gap"><button class="btn pri" data-act="retAsk" data-id="${b.id}">${ic('left')} ${b.returnDraft ? 'Reprendre la feuille retour' : 'Signaler le retour'}</button></div></section>${optPanel(b, optsOf(b.pendingOnReturn), { pending: true })}</div>
      <aside class="col">${add}</aside></div>`;
  }
  const rec = b.tasks.filter((t) => t.template);
  const obs = b.tasks.filter((t) => !t.template && !t.opt).sort((a, c) => (a.done - c.done) || (isLater(a) - isLater(c)) || ((c.blocked && !c.done) - (a.blocked && !a.done)));
  const tpls = tplsOf(s, b);
  const have = new Set(b.tasks.map((t) => t.template || t.title));
  const missing = tpls.filter((t) => !have.has(t)).length;
  const recPanel = `<section class="panel"><div class="phead"><h3>${ic('list')} Préparation</h3><span class="count mono">${st.recOpen} restante${st.recOpen > 1 ? 's' : ''}</span></div>
    <p class="mut small">Les tâches habituelles, du retour au départ.</p>
    ${ui.editRec
      ? `<ul class="tasks">${tpls.map((t, i) => tplEditRow(b, t, i, tpls.length)).join('')}</ul>
        <form class="inl" data-form="addTpl" data-id="${b.id}"><input name="title" placeholder="Nouvelle tâche habituelle" aria-label="Nouvelle tâche habituelle" autocomplete="off" data-draft="tpl-${b.id}"><button class="btn pri" type="submit">Ajouter</button></form>
        <label class="ck"><input type="checkbox" name="now" data-keep-now ${ui.tplNow !== false ? 'checked' : ''} data-chg="tplNow"> Ajouter aussi à la préparation en cours</label>
        <div class="row gap"><button class="btn" data-act="recEdit">${ic('check')} Terminer</button><button class="btn ghost" data-act="recReset" data-id="${b.id}">Reprendre la liste de la flotte</button></div>`
      : `${rec.length ? recGroups(s, b, rec) : empty('list', 'Aucune tâche habituelle', 'Définis la liste qui revient à chaque retour.')}
        <div class="row gap wrap"><button class="btn sm" data-act="recEdit">${ic('edit')} Modifier la liste</button>${missing ? `<button class="btn sm" data-act="addMissing" data-id="${b.id}">${ic('plus')} Ajouter les ${missing} manquante${missing > 1 ? 's' : ''}</button>` : ''}</div>`}
  </section>`;
  const obsPanel = `<section class="panel"><div class="phead"><h3>${ic('tool')} Observations ajoutées</h3><span class="count mono">${st.obsOpen} restante${st.obsOpen > 1 ? 's' : ''}</span></div>
    <p class="mut small">Les problèmes et interventions propres à ce bateau.</p>
    ${obs.length ? `<ul class="tasks">${obs.map((t) => taskRow(b, t)).join('')}</ul>${st.obsOpen === 0 ? `<div class="okbar">${ic('check')} Toutes les observations sont traitées${st.later ? ` · ${plural(st.later, 'reportée', 'reportées')} au retour` : ''}.</div>` : ''}`
      : empty('wave', 'Aucune observation', 'Note ce que tu vois sur le bateau avec le champ à droite.')}
  </section>`;
  return `<div class="two prepgrid"><div class="col">${recPanel}${obsPanel}${optPanel(b, optsOf(b.tasks))}</div><aside class="col">${add}</aside></div>`;
}

// ---- Moteurs (dans l'onglet Entretiens) ---------------------------------------------------
const fmtHrs = (v) => (v == null || v === '' ? '—' : `${String(v).replace('.', ',')} h`);
const ivText = (iv) => [iv.h ? `${iv.h} h` : '', iv.d ? (INTERVALS.find((i) => i.v === iv.d)?.l || `${iv.d} j`) : ''].filter(Boolean).join(' ou ');
function enginePanel(s, b, ui, now) {
  const mgr = remote.user?.role !== 'tech';
  const conf = engConf(s), model = engineModelOf(s, b), cnt = engCounter(b);
  const items = engItems(s, b, now);
  const fix = ui.engFix || {};
  const rows = items.map((x) => {
    const k = `${b.id}:${x.type.id}`, open = x.key === 'missing' || fix[k];
    const parts = (model.parts || []).filter((p) => p.type === x.type.id);
    const hist = (x.rec?.log || []).slice(1, 6);
    return `<li class="engrow ${x.key}">
      <div class="engtop"><b>${esc(x.type.label)}</b><span class="mstat ${x.key}">${esc(x.label)}</span></div>
      ${x.used != null ? `<div class="engbar" role="img" aria-label="${Math.round(x.used)} % de l’intervalle"><i style="width:${x.used.toFixed(0)}%"></i></div>` : ''}
      <p class="small mut">${x.h != null || x.date ? `Faite${x.h != null ? ` à <b>${fmtHrs(x.h)}</b>` : ''}${x.date ? ` le ${esc(fmtD(x.date))}` : ''}${x.next != null ? ` · prochaine à <b>${fmtHrs(x.next)}</b>` : ''}` : 'Pas encore renseignée'} · tous les ${esc(ivText(x.iv))}</p>
      ${parts.length ? `<p class="small engparts">${ic('bag')} ${parts.map((p) => `<span class="ep">${esc(p.label)}${p.ref ? ` <b class="mono">${esc(p.ref)}</b>` : ''}${p.qty && p.qty !== '1' ? ` <em>${/^\d+$/.test(p.qty) ? '×' : ''}${esc(p.qty)}</em>` : ''}</span>`).join('')}</p>` : ''}
      <div class="engact"><button type="button" class="btn sm" data-act="engDone" data-id="${b.id}" data-type="${esc(x.type.id)}">${ic('check')} Faite aujourd’hui${cnt ? ` · ${fmtHrs(cnt.h)}` : ''}</button>
        ${x.key === 'missing' ? '' : `<button type="button" class="linkbtn small" data-act="engFix" data-k="${esc(k)}" aria-expanded="${!!open}">${open ? 'Fermer' : 'Corriger'}</button>`}</div>
      ${open ? `<div class="englast"><span class="k">${x.key === 'missing' ? 'Dernière fois (si connue)' : 'Dernière fois'}</span>
        <label class="engh-in"><input inputmode="decimal" value="${esc(x.rec?.hours || '')}" placeholder="—" aria-label="${esc(x.type.label)} : compteur" data-chg="engF" data-id="${b.id}" data-type="${esc(x.type.id)}" data-f="hours"><em>h</em></label>
        <input type="date" value="${esc(x.rec?.date || '')}" aria-label="${esc(x.type.label)} : date" data-chg="engF" data-id="${b.id}" data-type="${esc(x.type.id)}" data-f="date">
        ${hist.length ? `<p class="small mut enghist">Avant : ${hist.map((y) => `${fmtHrs(y.h)}${y.d ? ` (${esc(fmtD(y.d))}${y.by ? `, ${esc(y.by)}` : ''})` : ''}`).join(' · ')}</p>` : ''}</div>` : ''}
    </li>`;
  }).join('');
  const modelSel = mgr && conf.models.length > 1
    ? `<select class="engmodel" aria-label="Modèle de moteur" data-chg="engModel" data-id="${b.id}">${conf.models.map((m) => `<option value="${esc(m.id)}"${m.id === model.id ? ' selected' : ''}>${esc(m.name)}</option>`).join('')}</select>`
    : `<b>${esc(model.name)}</b>`;
  return `<section class="panel engp"><div class="phead"><h3>${ic('engine')} Moteurs</h3><span class="mono engcnt">${cnt ? fmtHrs(cnt.h) : '— h'}</span></div>
    <p class="small mut engsub">Modèle : ${modelSel}${mgr ? ` · <button type="button" class="linkbtn small" data-act="nav" data-to="engines">Périodicités</button>` : ''}<br>Compteur suivi : le plus haut des deux moteurs${cnt?.both ? ` (${cnt.side})` : ''}.</p>
    ${rows ? `<ul class="englist">${rows}</ul>` : '<p class="mut small">Aucun entretien moteur suivi pour ce modèle.</p>'}
  </section>`;
}

// ---- Entretiens ------------------------------------------------------------------------
function tabMaint(s, b, ui, now) {
  const lh = latestHours(b);
  const items = b.maintenance.filter((m) => !m.eng).map((m) => {
    const ms = maintStatus(m, b, now);
    const eng = /moteur/i.test(m.title) || !!m.intervalHours; // heures moteur : seulement pour l’entretien moteur
    return `<article class="panel mrow ${ms.key}"><header><h3>${esc(m.title)}</h3><span class="mstat ${ms.key}">${esc(ms.label)}</span>
      <button class="ibtn" data-act="maintDel" data-id="${b.id}" data-mid="${m.id}" aria-label="Retirer ${esc(m.title)}">${ic('trash')}</button></header>
      <div class="${eng ? 'grid4' : 'grid2'}">
        <div class="fld"><label class="k" for="md-${m.id}">Dernier contrôle${m.by ? ` · ${esc(m.by)}` : ''}</label><input id="md-${m.id}" type="date" value="${esc(m.date)}" data-chg="maint" data-id="${b.id}" data-mid="${m.id}" data-f="date"></div>
        <div class="fld"><label class="k" for="mi-${m.id}">Échéance</label><select id="mi-${m.id}" data-chg="maint" data-id="${b.id}" data-mid="${m.id}" data-f="intervalDays">${INTERVALS.map((i) => `<option value="${i.v}"${(m.intervalDays || 0) === i.v ? ' selected' : ''}>${i.l}</option>`).join('')}</select></div>
${eng ? `<div class="fld"><label class="k" for="mh-${m.id}">Heures moteur au contrôle</label><input id="mh-${m.id}" inputmode="decimal" value="${esc(m.hours)}" data-chg="maint" data-id="${b.id}" data-mid="${m.id}" data-f="hours"></div><div class="fld"><label class="k" for="mj-${m.id}">Tous les (h)</label><input id="mj-${m.id}" inputmode="numeric" value="${m.intervalHours || ''}" placeholder="—" data-chg="maint" data-id="${b.id}" data-mid="${m.id}" data-f="intervalHours"></div>` : ''}
      </div>
      <div class="fld"><label class="k" for="mn-${m.id}">Notes</label><textarea id="mn-${m.id}" rows="2" data-chg="maint" data-id="${b.id}" data-mid="${m.id}" data-f="notes">${esc(m.notes)}</textarea></div></article>`;
  }).join('');
  const evs = [...b.importantEvents].sort((a, c) => (c.pinned - a.pinned) || String(c.date).localeCompare(String(a.date)));
  return `<div class="two even"><section class="col"><div class="phead big"><div><h2>Entretiens</h2><p class="mut small">Les échéances en heures se calculent à partir du dernier relevé moteur.</p></div></div>
    <div class="panel hours"><h3>Relevé moteur</h3>
      <div class="grid2"><div class="fld"><label class="k" for="hp-${b.id}">Bâbord (h)</label><input id="hp-${b.id}" inputmode="decimal" value="${esc(b.hours?.port ?? '')}" placeholder="${lh?.port != null ? esc(lh.port) : ''}" data-chg="hours" data-id="${b.id}" data-f="port"></div>
      <div class="fld"><label class="k" for="hs-${b.id}">Tribord (h)</label><input id="hs-${b.id}" inputmode="decimal" value="${esc(b.hours?.stbd ?? '')}" placeholder="${lh?.stbd != null ? esc(lh.stbd) : ''}" data-chg="hours" data-id="${b.id}" data-f="stbd"></div></div>
      <p class="mut small">${lh ? `Dernier relevé : ${esc([lh.port, lh.stbd].filter((x) => x != null).join(' / '))} h${lh.date ? ` · ${esc(fmtD(lh.date))}` : ''}` : 'Aucun relevé pour l’instant.'}</p></div>
    ${enginePanel(s, b, ui, now)}
    ${items || empty('tool', 'Aucun entretien suivi')}
    <form class="inl" data-form="addMaint" data-id="${b.id}"><input name="title" placeholder="Nouvel entretien (ex. Winchs)" aria-label="Nouvel entretien" autocomplete="off" data-draft="maint-${b.id}"><button class="btn pri" type="submit">Ajouter</button></form></section>
    <section class="col"><div class="phead big"><div><h2>Événements importants</h2><p class="mut small">Un événement épinglé apparaît dans « À retenir » en haut de la page.</p></div></div>
    ${evs.length ? `<ul class="panel evl">${evs.map((e) => `<li><div><span class="cat">${esc(e.category || 'Autre')}</span><span class="mono mut small">${esc(fmtD(e.date))}</span>${e.pinned ? '<span class="pinned">Épinglé</span>' : ''}<p>${esc(e.title)}</p>${e.details ? `<p class="mut small">${esc(e.details)}</p>` : ''}</div>
      <div class="row"><button class="ibtn ${e.pinned ? 'on' : ''}" data-act="evPin" data-id="${b.id}" data-eid="${e.id}" aria-pressed="${!!e.pinned}" aria-label="Épingler">${ic('bookmark')}</button><button class="ibtn" data-act="evDel" data-id="${b.id}" data-eid="${e.id}" aria-label="Retirer">${ic('x')}</button></div></li>`).join('')}</ul>` : empty('bookmark', 'Aucun événement', 'Garde ici les remplacements de pièces et les pannes marquantes.')}
    <form class="panel formrow" data-form="addEvent" data-id="${b.id}"><div class="fld"><label class="k" for="ev-t">Événement</label><input id="ev-t" name="title" required autocomplete="off"></div>
      <div class="grid2"><div class="fld"><label class="k" for="ev-d">Date</label><input id="ev-d" type="date" name="date" value="${new Date().toISOString().slice(0, 10)}"></div>
      <div class="fld"><label class="k" for="ev-c">Catégorie</label><select id="ev-c" name="category">${CATEGORIES.map((c) => `<option>${c}</option>`).join('')}</select></div></div>
      <div class="fld"><label class="k" for="ev-x">Détails</label><textarea id="ev-x" name="details" rows="2"></textarea></div>
      <label class="ck"><input type="checkbox" name="pinned"> Épingler dans « À retenir »</label>
      <div><button class="btn pri" type="submit">Enregistrer l’événement</button></div></form></section></div>`;
}

// ---- Archives & suivi --------------------------------------------------------------------
const ostate = (o) => { const x = obsState(o); return `<span class="ost ${x.key}">${x.label}</span>`; };
function obsLine(o, b) {
  const meta = [];
  if (o.origin) meta.push(`Constatée le ${esc(fmtD(o.origin))}`);
  if (o.done && o.doneAt) meta.push(`réglée le ${esc(fmtD(o.doneAt))}`);
  if (o.blocked && !o.done) meta.push(`<b class="t-bad imp" title="Importante" aria-label="Importante">${ic('alert')}</b>`);
  return `<li class="${o.bill ? 'billed' : ''}">${ostate(o)}<div><div class="ttl">${esc(o.title)}${o.bill ? ` <span class="billtag">${ic('euro')} ${billText(o)}</span>` : ''}</div>${meta.length ? `<div class="tmeta">${meta.join(' · ')}</div>` : ''}${o.bill ? `<div class="billf">${billedBox(b, o)}</div>` : ''}</div></li>`;
}
// ---- État du bateau : points sans échéance, traités quand on a le temps -------------------------------------
function condItems(b, c) {
  const it = (act, icn, label, cls = '') => `<button type="button" class="topt ${cls}" data-act="${act}" data-menu="1" data-id="${b.id}" data-cid="${c.id}">${ic(icn)}<span>${label}</span></button>`;
  return `${it('cEdit', 'edit', 'Modifier le texte')}${c.done ? '' : it('condImp', 'alert', c.blocked ? 'Retirer « important »' : 'Marquer important', c.blocked ? 'on imp' : 'imp')}${c.done ? '' : it('condPrep', 'list', 'À faire maintenant (dans la préparation)')}${it('condDel', 'x', 'Supprimer', 'danger')}`;
}
/** Ordre des petits travaux : les importants d'abord, puis du plus ancien au plus récent. */
export const condOrder = (x, y) => (!!y.blocked - !!x.blocked) || String(x.origin || x.at).localeCompare(String(y.origin || y.at));
export function condSheet(b, cid) {
  const c = (b.condition || []).find((x) => x.id === cid);
  if (!c) return '';
  return `<div class="tsheet-back" data-act="cMenuNo"></div><div class="tsheet" role="dialog" aria-modal="true" aria-label="Actions sur le point"><div class="grab"></div>
    <p class="tsh-t">${esc(c.title)}</p>${condItems(b, c)}<button type="button" class="tsh-no" data-act="cMenuNo">Annuler</button></div>`;
}
/** Une ligne de l'état du bateau (fiche du bateau et page « État des bateaux »). */
export function condRow(b, c, open = null, editing = null) {
  const meta = [`Noté le ${esc(fmtD(c.origin || c.at))}${c.notedBy || c.by ? ` · ${esc(c.notedBy || c.by)}` : ''}`];
  if (c.done && c.doneAt) meta.push(`Réglé le ${esc(fmtD(c.doneAt))}${c.doneBy ? ` · ${esc(c.doneBy)}` : ''}`);
  const imp = c.blocked && !c.done ? `<b class="t-bad imp" title="Important" aria-label="Important">${ic('alert')}</b>` : '';
  return `<li class="task ${imp ? 'blocked' : ''} ${editing === c.id ? 'editing' : ''} ${c.done ? 'done' : ''}"><button type="button" class="chk" role="checkbox" aria-checked="${!!c.done}" aria-label="Réglé : ${esc(c.title)}" data-act="condDone" data-id="${b.id}" data-cid="${c.id}" data-fk="cd-${c.id}">${ic('check')}</button>
    <div class="tbody">${editing === c.id
      ? `<form class="tedit" data-form="cRename" data-id="${b.id}" data-cid="${c.id}"><input name="title" value="${esc(c.title)}" data-draft="ce-${c.id}" aria-label="Modifier le point" autocomplete="off" autofocus><div class="row gap"><button type="submit" class="btn pri sm">Enregistrer</button><button type="button" class="btn sm" data-act="cEditNo">Annuler</button></div></form>`
      : `<div class="ttl">${esc(c.title)}<button type="button" class="ttl-ed" title="Modifier le texte" data-act="cEdit" data-id="${b.id}" data-cid="${c.id}" aria-label="Modifier : ${esc(c.title)}">${ic('edit')}</button></div>`}<div class="tmeta">${imp}${meta.join('<span>·</span>')}</div></div>
    <button type="button" class="tmore ${open === c.id ? 'on' : ''}" data-act="cMenu" data-id="${b.id}" data-cid="${c.id}" aria-haspopup="menu" aria-expanded="${open === c.id}" aria-label="Actions : ${esc(c.title)}">${ic('more')}</button>${open === c.id ? `<div class="tpop-back" data-act="cMenuNo"></div><div class="tpop" role="menu">${condItems(b, c)}</div>` : ''}</li>`;
}
function tabEtat(b, ui) {
  const list = b.condition || [];
  const open = list.filter((c) => !c.done).sort(condOrder);
  const done = list.filter((c) => c.done).sort((x, y) => String(y.doneAt || '').localeCompare(String(x.doneAt || '')));
  const m = ui.condMenu || null;
  const draft = ui.drafts[`cond-${b.id}`] || '';
  return `<div class="two"><div class="col"><section class="panel"><div class="phead"><h3>${ic('state')} État du bateau</h3><span class="count mono">${plural(open.length, 'point', 'points')}</span></div>
      <p class="mut small">Ce qui ne presse pas : usure, petits dégâts, finitions. Ces points ne comptent pas dans la préparation et ne reviennent pas à chaque retour. On s’en occupe quand on a le temps.</p>
      ${open.length ? `<ul class="tasks">${open.map((c) => condRow(b, c, m, ui.editCond)).join('')}</ul>` : empty('check', 'Rien à signaler', 'Note ici l’usure et les petits dégâts, ou envoie une observation depuis son menu « ••• ».')}
      ${done.length ? `<details class="conddone"><summary>${plural(done.length, 'point réglé', 'points réglés')}</summary><ul class="tasks">${done.map((c) => condRow(b, c, m, ui.editCond)).join('')}</ul></details>` : ''}
    </section></div>
    <aside class="col"><section class="panel addobs"><div class="ico">${ic('plus')}</div><h3>Noter dans l’état du bateau</h3>
      <p class="mut small">Une ligne par point.</p>
      <form data-form="condAdd" data-id="${b.id}"><textarea name="cond" rows="4" placeholder="Exemple :&#10;Éclat de gel coat jupe tribord&#10;Trace sur la boiserie du carré" data-draft="cond-${b.id}" aria-label="État du bateau">${esc(draft)}</textarea>
      <button class="btn pri wide" type="submit">Ajouter ${ic('right')}</button></form></section></aside></div>`;
}

function tabArchives(s, b, ui) {
  const all = observationsOf(b);
  const f = ui.obsF || 'all';
  const nDone = all.filter((o) => o.done).length, nOpen = all.length - nDone;
  const nBill = all.filter((o) => o.bill).length;
  const total = all.filter((o) => o.bill && o.hours).reduce((a, o) => a + Number(o.hours), 0);
  const list = all.filter((o) => (f === 'done' ? o.done : f === 'open' ? !o.done : f === 'bill' ? o.bill : true));
  const seg = (k, l, n) => `<button type="button" class="${f === k ? 'on' : ''}" data-act="obsF" data-v="${k}" aria-pressed="${f === k}">${l} <span class="mono">${n}</span></button>`;
  const hist = b.history.map((e) => {
    const obs = e.tasks.filter((t) => !t.template), rec = e.tasks.filter((t) => t.template);
    const recDone = rec.filter((t) => t.done).length, obsDone = obs.filter((t) => t.done).length;
    const label = e.kind === 'departure' ? `Départ${e.automatic ? ' automatique' : ''}` : e.kind === 'return' ? 'Retour' : 'Archive';
    return `<details class="panel hist"><summary><b>${label}</b><span class="mono mut">${esc(e.at ? fmtDT(e.at) : fmtD(e.date))}${e.by ? ` · ${esc(e.by)}` : ''}</span>
      <span class="mut">${obs.length ? `${obsDone}/${plural(obs.length, 'observation réglée', 'observations réglées')}` : 'Aucune observation'}</span></summary>
      ${obs.length ? `<ul class="obshist">${obs.map((t) => `<li class="${t.bill ? 'billed' : ''}"><span class="ost ${t.done ? 'done' : 'carry'}">${t.done ? 'Réglée' : 'Reportée'}</span><div><div class="ttl">${esc(t.title)}${t.bill ? ` <span class="billtag">${ic('euro')} ${billText(t)}</span>` : ''}</div><div class="tmeta">${t.origin ? `Constatée le ${esc(fmtD(t.origin))}` : ''}${t.done && t.doneAt ? ` · réglée le ${esc(fmtD(t.doneAt))}` : ''}</div></div></li>`).join('')}</ul>` : ''}
      <p class="mut small">Préparation du ${esc(fmtD(e.date))} · tâches habituelles : ${recDone}/${rec.length} terminées.</p></details>`;
  }).join('');
  return `<div class="two"><section class="col">
    <div class="phead big"><div><h2>Observations</h2><p class="mut small">Tout ce qui a été noté sur ${esc(b.name)}, réglé ou non, de la plus récente à la plus ancienne.</p></div></div>
    <div class="seg" role="group" aria-label="Filtrer les observations">${seg('all', 'Toutes', all.length)}${seg('open', 'À traiter', nOpen)}${seg('done', 'Réglées', nDone)}${seg('bill', 'À refacturer', nBill)}</div>
    ${nBill ? `<div class="billsum">${ic('euro')}<span><b>${plural(nBill, 'observation à refacturer', 'observations à refacturer')}</b>${total ? ` · ${esc(hrs(Math.round(total * 100) / 100))} au total` : ''}</span><button class="btn sm" data-act="nav" data-to="backup">${ic('file')} Rapport du mois</button></div>` : ''}
    ${list.length ? `<ul class="panel obshist">${list.map((o) => obsLine(o, b)).join('')}</ul>` : empty('wave', 'Aucune observation', f === 'all' ? 'Les observations ajoutées dans la préparation apparaîtront ici.' : 'Rien pour ce filtre.')}
    ${(b.returnSheets || []).length ? `<div class="phead big"><div><h2>Feuilles retour</h2><p class="mut small">Une feuille par retour, avec son dossier. Consultable et imprimable en PDF.</p></div><span class="count mono">${b.returnSheets.length}</span></div>
    <ul class="panel rsheets">${b.returnSheets.map((r) => { const nd = Object.values(r.values || {}).filter((v) => v === 'def').length; return `<li><button type="button" data-act="rView" data-id="${b.id}" data-sheet="${esc(r.id)}"><span><b>${esc(fmtDT(r.at))}</b>${r.stay?.dossier ? ` · <span class="mono">${esc(r.stay.dossier)}</span>` : ''}${r.stay?.client ? ` · ${esc(r.stay.client)}` : ''}<br><span class="mut small">${r.by ? `${esc(r.by)} · ` : ''}${nd ? `<b class="t-bad">${plural(nd, 'défaut', 'défauts')}</b>` : 'Aucun défaut'}</span></span>${ic('chevR')}</button></li>`; }).join('')}</ul>` : ''}
    <div class="phead big"><div><h2>Préparations archivées</h2><p class="mut small">Une archive à chaque départ signalé et à chaque nouveau retour.</p></div><span class="count mono">${b.history.length}</span></div>
    ${hist || empty('history', 'Aucune archive', 'La préparation est archivée au départ et au nouveau retour.')}</section>
    <aside class="col"><div class="phead big"><div><h2>Journal</h2></div><span class="count mono">${b.logs.length}</span></div>
    ${b.logs.length ? `<ul class="panel log">${b.logs.slice(0, 80).map((l) => `<li><time class="mono mut">${esc(fmtDT(l.date))}</time><span>${esc(l.text)}</span></li>`).join('')}</ul>` : empty('history', 'Journal vide')}</aside></div>`;
}

// ---- Réglages -------------------------------------------------------------------------------
// ---- Starlink (ces informations ne sont reprises nulle part ailleurs) ------------------------------
function tabStarlink(b, ui) {
  const sl = b.starlink || {};
  const show = !!ui.slShow;
  const state = sl.on === true ? 'on' : sl.on === false ? 'off' : 'unk';
  const stateTxt = { on: 'Activée', off: 'Désactivée', unk: 'Non renseignée' }[state];
  let qr = '';
  if (sl.ssid) { try { qr = qrSvg(wifiQrText(sl.ssid, sl.pass), { label: `QR code du wifi ${sl.ssid}` }); } catch { qr = ''; } }
  const masked = sl.pass ? (show ? esc(sl.pass) : '•'.repeat(Math.min(12, Math.max(8, sl.pass.length)))) : '—';
  const card = `<section class="panel slcard ${state}">
    <div class="phead"><h3>${ic('wifi')} Wifi à bord</h3><span class="slstate ${state}"><i></i>${stateTxt}${sl.type ? ` · ${esc(sl.type)}` : ''}</span></div>
    <div class="slbody">
      ${qr ? `<figure class="slqr">${qr}<figcaption>Scanner avec l’appareil photo pour se connecter</figcaption><button type="button" class="btn sm slshare" data-act="slShare" data-id="${b.id}">${ic('share')} Partager le QR code</button></figure>` : `<div class="slqr empty">${ic('wifi')}<span>Le QR code apparaît dès que le nom du wifi est rempli.</span></div>`}
      <dl class="slinfo">
        <div><dt>Nom du wifi</dt><dd>${sl.ssid ? esc(sl.ssid) : '—'}</dd></div>
        <div><dt>Mot de passe</dt><dd class="slpw"><span class="mono ${show ? '' : 'masked'}">${masked}</span>${sl.pass ? `<button type="button" class="ibtn sm" data-act="slShow" aria-pressed="${show}" aria-label="${show ? 'Masquer' : 'Afficher'} le mot de passe">${ic('eye')}</button><button type="button" class="ibtn sm" data-act="slCopy" data-id="${b.id}" aria-label="Copier le mot de passe">${ic('copy')}</button>` : ''}</dd></div>
        <div><dt>N° de série</dt><dd class="mono">${sl.serial ? esc(sl.serial) : '—'}</dd></div>
      </dl>
    </div>
  </section>`;
  const yes = sl.on === true, no = sl.on === false;
  const form = `<section class="panel slform"><div class="phead"><h3>${ic('sat')} Antenne Starlink</h3></div>
    <div class="fld"><span class="k">Antenne activée</span><div class="seg slseg" role="group" aria-label="Antenne activée">
      <button type="button" class="${yes ? 'on yes' : ''}" aria-pressed="${yes}" data-act="slSet" data-id="${b.id}" data-f="on" data-v="${yes ? '' : 'true'}">Oui</button>
      <button type="button" class="${no ? 'on no' : ''}" aria-pressed="${no}" data-act="slSet" data-id="${b.id}" data-f="on" data-v="${no ? '' : 'false'}">Non</button></div></div>
    <div class="fld"><label class="k" for="sl-serial">Numéro de série de l’antenne</label><input id="sl-serial" class="mono" value="${esc(sl.serial || '')}" placeholder="Ex. : 2DWC231500012345" autocomplete="off" spellcheck="false" data-chg="sl" data-id="${b.id}" data-f="serial"></div>
    <div class="fld"><span class="k">Type d’antenne</span><div class="seg slseg" role="group" aria-label="Type d’antenne">${STARLINK_TYPES.map((t) => `<button type="button" class="${sl.type === t ? 'on' : ''}" aria-pressed="${sl.type === t}" data-act="slSet" data-id="${b.id}" data-f="type" data-v="${sl.type === t ? '' : t}">${t}</button>`).join('')}</div></div>
    <div class="grid2">
      <div class="fld"><label class="k" for="sl-ssid">Nom du wifi</label><input id="sl-ssid" value="${esc(sl.ssid || '')}" placeholder="Ex. : STARLINK-MAHANA" autocomplete="off" spellcheck="false" data-chg="sl" data-id="${b.id}" data-f="ssid"></div>
      <div class="fld"><label class="k" for="sl-pass">Mot de passe du wifi</label><div class="slpass"><input id="sl-pass" type="${show ? 'text' : 'password'}" value="${esc(sl.pass || '')}" autocomplete="new-password" spellcheck="false" data-chg="sl" data-id="${b.id}" data-f="pass"><button type="button" class="ibtn" data-act="slShow" aria-pressed="${show}" aria-label="${show ? 'Masquer' : 'Afficher'} le mot de passe">${ic('eye')}</button></div></div>
    </div>
    <p class="mut small">Ces informations restent dans cet onglet : elles n’apparaissent nulle part ailleurs dans Hublot.</p>
  </section>`;
  return `<div class="slwrap">${card}${form}</div>`;
}

function tabReglages(s, b, ui) {
  return `<div class="two even"><section class="col"><form class="panel formrow" data-form="saveBoat" data-id="${b.id}"><h3>Ce bateau</h3>
    <div class="fld"><label class="k" for="st-n">Nom</label><input id="st-n" name="name" value="${esc(b.name)}" required></div>
    <div class="fld"><label class="k" for="st-m">Modèle</label><input id="st-m" name="model" value="${esc(b.model)}"></div>
    <div class="grid2"><div class="fld"><label class="k" for="st-b">Base</label><select id="st-b" name="base"><option value="">Sans base</option>${BASES.map((x) => `<option${b.base === x ? ' selected' : ''}>${x}</option>`).join('')}</select></div>
    <div class="fld"><label class="k" for="st-o">Nom de la base si « Autre »</label><input id="st-o" name="otherBase" value="${esc(b.otherBase)}"></div></div>
    <div><button class="btn pri" type="submit">Enregistrer</button></div></form></section>
    <section class="col"><div class="panel formrow"><h3>Zone sensible</h3><p class="mut small">Supprime le bateau, ses archives, ses observations et son journal. Tu peux annuler juste après, ou exporter une sauvegarde avant.</p>
      ${ui.confirm === 'delBoat' ? `<div class="row gap"><button class="btn bad solid" data-act="delBoat" data-id="${b.id}">Oui, supprimer ${esc(b.name)}</button><button class="btn" data-act="confirmNo">Annuler</button></div>` : `<div><button class="btn bad" data-act="confirmAsk" data-v="delBoat">${ic('trash')} Supprimer le bateau</button></div>`}</div></section></div>`;
}

export function boatView(s, ui, id, now = new Date()) {
  editingTask = ui.editTask || null;
  menuTask = ui.tab === 'prep' ? ui.taskMenu || null : null;
  const b = s.boats.find((x) => x.id === id);
  if (!b) return `<div class="page-head"><h1>Bateau introuvable</h1></div>${empty('boat', 'Ce bateau n’existe plus', '', `<button class="btn" data-act="nav" data-to="overview">Retour à la flotte</button>`)}`;
  if (!TABS.some((t) => t[0] === ui.tab)) ui.tab = 'prep';
  const body = ui.tab === 'maint' ? tabMaint(s, b, ui, now)
    : ui.tab === 'etat' ? tabEtat(b, ui) : ui.tab === 'archives' ? tabArchives(s, b, ui) : ui.tab === 'starlink' ? tabStarlink(b, ui) : ui.tab === 'reglages' ? tabReglages(s, b, ui) : tabPrep(s, b, ui, now);
  return header(s, b, ui, now) + `<div class="tabpane" role="tabpanel" aria-labelledby="tab-${ui.tab}">${body}</div>${ui.taskMenu && ui.tab === 'prep' ? taskMenu(b, ui.taskMenu) : ''}${ui.condMenu && ui.tab === 'etat' ? condSheet(b, ui.condMenu) : ''}`;
}

// ---- Réservations : dossier, client, skipper, hôtesse, options (sous « Prochain départ ») ----------------
/** Convoyages inter-îles à venir ou en cours (d'après les réservations). */
const resaPlaceName = (x) => esc(String(x || '?').replace(/^Marina\s+/i, ''));
/** Location (en cours ou à venir) : dossier, client, skipper, puis port et dates. */
function stayRow(label, x, cls) {
  const bits = [
    x.dossier ? `Dossier <span class="mono">${esc(shortDossier(x.dossier))}</span>` : '',
    x.client ? esc(x.client) : '',
    x.mode === 'skipper' ? `${ic('users')} Skipper : ${esc(x.skipper && x.skipper !== 'à attribuer' ? x.skipper : 'à attribuer')}` : 'Sans skipper',
    x.hostess ? `Hôtesse : ${esc(x.hostess)}` : '',
  ].filter(Boolean);
  const where = x.depBase && x.retBase && resaPlaceName(x.depBase) !== resaPlaceName(x.retBase) ? `${resaPlaceName(x.depBase)} → ${resaPlaceName(x.retBase)}` : x.depBase ? resaPlaceName(x.depBase) : '';
  const when = x.dep ? `${esc(fmtWDT(x.dep))}${x.ret ? ` → ${esc(fmtWDT(x.ret))}` : ''}` : '';
  return { at: x.dep || '', html: `<div class="resarow ${cls}">${ic(cls === 'cur' ? 'send' : 'calendar')}<div><p><b>${label}</b> · ${bits.join(' · ')}</p>${where || when ? `<p class="small mut">${[where, when].filter(Boolean).join(' · ')}</p>` : ''}</div></div>` };
}
/** Convoyages inter-îles à venir ou en cours (d'après les réservations). */
function convoyRows(r) {
  return (r.moves || []).filter((m) => m.type === 'convoyage').map((m) => ({ at: m.dep || '', html: `<div class="resarow conv">${ic('boat')}<div><p><b>${r.conv && m === r.moves[0] ? 'Convoyage en cours' : 'Convoyage'}</b> · ${resaPlaceName(m.depBase)} → ${resaPlaceName(m.retBase)}${m.critique ? ' <span class="tag tight">Moins de 24 h</span>' : ''}</p>
    <p class="small mut">${esc(fmtWDT(m.dep))}${m.ret ? ` → ${esc(fmtWDT(m.ret))}` : ''} · ${m.who ? `Convoyeur : ${esc(m.who)}` : 'Convoyeur à attribuer'}</p></div></div>` }));
}
function resaBlock(b, ui) {
  const r = b.resa;
  if (!r) return '';
  const st = resaStay(b);
  const field = b.inRental ? 'returnDate' : 'departure';
  const api = 'homeRet' in r ? (b.inRental ? r.homeRet : r.homeDep) : b.inRental ? (r.status === 'sea' ? r.nextRet : '') : r.nextDep;
  const differs = api && b[field] && b[field].slice(0, 16) !== api;
  // Tout ce que disent les réservations, dans l'ordre : location en cours, convoyages, prochaine location
  const cur = !r.conv && (r.status === 'sea' || b.inRental) && r.cur ? r.cur : null;
  const rows = [
    ...(cur ? [stayRow('Location en cours', cur, 'cur')] : []),
    ...convoyRows(r),
    ...(r.next && r.next.dossier !== cur?.dossier ? [stayRow('Prochaine location', r.next, 'next')] : []),
  ].sort((x, y) => (x.at || '9').localeCompare(y.at || '9'));
  return `<section class="panel resa" aria-label="Réservation">
    <span class="eyebrow">Réservations</span>
    ${rows.length ? rows.map((x) => x.html).join('') : '<p class="small mut">Aucune réservation à venir</p>'}
    ${isTight(b) ? `<div class="resaopts"><span class="tag tight">${ic('clock')} Collé : repart le jour même</span></div>` : ''}
    ${!b.inRental && st?.options?.length ? `<p class="small mut">Options : ${st.options.map((o) => esc(`${o.label}${o.qty > 1 ? ` ×${o.qty}` : ''}`)).join(', ')} · ajoutées à la préparation, à cocher</p>` : ''}
    ${differs ? `<p class="small t-warn">Réservation : ${esc(fmtWDT(api))}${ui.isManager ? ` <button type="button" class="linkbtn" data-act="resaUse" data-id="${b.id}" data-v="${esc(api)}">Reprendre cette date</button>` : ''}</p>` : ''}
    ${manualBase(b) && resaPlace(b) && placeBase(resaPlace(b)) !== b.base ? `<p class="small mut">Base choisie à la main : <b>${esc(b.base || 'aucune')}</b> · d’après les réservations : ${resaPlaceName(resaPlace(b))}</p>` : ''}
    ${resaMismatch(b) ? `<p class="small t-bad">${ic('alert')} Réservations : ${r.status === 'sea' ? 'en mer' : 'à quai'} · Hublot : ${b.inRental ? 'en location' : 'à quai'}. À vérifier.</p>` : ''}
    <p class="small mut resaat">Réservations mises à jour ${esc(fmtDT(r.at))}${ui.isManager ? ` · <button type="button" class="linkbtn" data-act="resaRefresh">Actualiser</button>` : ''}</p>
  </section>`;
}
