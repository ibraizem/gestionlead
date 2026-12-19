const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));
const dateTime = (value) => value ? new Date(value).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '—';
const localInputTime = (value) => {
  const date = new Date(value);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
};
const isOpen = (lead) => !lead.st || lead.statusKind === 'retry';
const state = {
  user: null, csrf: '', tab: 'leads', leads: [], statuses: [], agents: [], users: [],
  overview: null, settings: { phoneScheme: 'tel' }, selectedId: '', filter: 'open',
  search: '', pendingStatus: '', tempCredential: null
};

function toast(message, error = false) {
  const node = $('#toast');
  node.textContent = message;
  node.style.background = error ? '#9d2430' : '#16213a';
  node.style.display = 'block';
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { node.style.display = 'none'; }, 3200);
}

async function api(path, options = {}) {
  const method = options.method || 'GET';
  const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers };
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && path !== '/api/login') {
    headers['X-CSRF-Token'] = state.csrf;
  }
  const response = await fetch(path, {
    ...options,
    method,
    headers,
    credentials: 'same-origin',
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  let result = {};
  try {
    result = await response.json();
  } catch {
    throw new Error('Réponse invalide du serveur.');
  }
  if (!response.ok) {
    if (response.status === 401 && path !== '/api/login') {
      state.user = null;
      state.csrf = '';
      render();
    }
    throw new Error(result.error || `Erreur (${response.status}).`);
  }
  return result;
}

function roleLabel(role) {
  return ({ admin: 'Administrateur', manager: 'Responsable', agent: 'Agent' })[role] || role;
}

function renderLogin(message = '') {
  $('#header-actions').innerHTML = '';
  $('#app').innerHTML = `
    <section class="panel" style="max-width:440px;margin:0 auto">
      <h2>Connexion à l’espace de travail</h2>
      <p class="hint">Utilisez le compte créé par votre administrateur.</p>
      ${message ? `<p class="error" role="alert">${escapeHtml(message)}</p>` : ''}
      <form data-form="login" class="form-grid" style="grid-template-columns:1fr">
        <label>Adresse e-mail<input name="email" type="email" autocomplete="username" required autofocus></label>
        <label>Mot de passe<input name="password" type="password" autocomplete="current-password" required></label>
        <button type="submit">Se connecter</button>
      </form>
    </section>`;
}

function renderHeader() {
  const tabs = [{ id: 'leads', label: state.user.role === 'agent' ? 'Mes leads' : 'Leads' }];
  if (['manager', 'admin'].includes(state.user.role)) tabs.push({ id: 'overview', label: 'Pilotage' });
  if (state.user.role === 'admin') {
    tabs.push({ id: 'users', label: 'Comptes' }, { id: 'settings', label: 'Statuts & paramètres' });
  }
  tabs.push({ id: 'account', label: 'Mon compte' });
  $('#header-actions').innerHTML = `
    <nav class="nav" aria-label="Navigation principale">
      ${tabs.map((tab) => `<button class="nav-button ${state.tab === tab.id ? 'active' : ''}" data-tab="${tab.id}">${tab.label}</button>`).join('')}
    </nav>
    <span class="muted" style="color:#fff">${escapeHtml(state.user.name)} · ${roleLabel(state.user.role)}</span>
    <button class="nav-button" data-action="logout">Déconnexion</button>`;
}

function render() {
  if (!state.user) {
    renderLogin();
    return;
  }
  if (state.user.mustChangePassword) {
    renderFirstPassword();
    return;
  }
  renderHeader();
  const pages = {
    leads: renderLeads,
    overview: renderOverview,
    users: renderUsers,
    settings: renderSettings,
    account: renderAccount
  };
  (pages[state.tab] || renderLeads)();
}

function renderFirstPassword() {
  $('#header-actions').innerHTML = `
    <span class="muted" style="color:#fff">${escapeHtml(state.user.name)} · première connexion</span>
    <button class="nav-button" data-action="logout">Déconnexion</button>`;
  $('#app').innerHTML = `
    <section class="panel" style="max-width:520px;margin:0 auto">
      <h2>Choisissez votre mot de passe personnel</h2>
      <p class="hint">Pour sécuriser le compte, remplacez le mot de passe temporaire avant d’accéder à l’application.</p>
      <form data-form="first-password" class="form-grid" style="grid-template-columns:1fr">
        <label>Nouveau mot de passe<input name="password" type="password" minlength="8" autocomplete="new-password" required autofocus></label>
        <label>Confirmer le nouveau mot de passe<input name="confirmation" type="password" minlength="8" autocomplete="new-password" required></label>
        <button type="submit">Enregistrer et continuer</button>
      </form>
    </section>`;
}

async function refreshData({ keepSelection = true } = {}) {
  const selected = keepSelection ? state.selectedId : '';
  const [leads, statuses] = await Promise.all([api('/api/leads'), api('/api/statuses')]);
  state.leads = leads;
  state.statuses = statuses;
  state.settings = await api('/api/settings');
  if (['manager', 'admin'].includes(state.user.role)) {
    state.agents = await api('/api/agents');
    state.overview = await api('/api/overview');
  }
  if (state.user.role === 'admin') {
    state.users = await api('/api/users');
  }
  state.selectedId = state.leads.some((lead) => lead.id === selected) ? selected : (state.leads[0]?.id || '');
  render();
}

function leadMatchesFilter(lead) {
  const now = Date.now();
  if (state.filter === 'open' && !isOpen(lead)) return false;
  if (state.filter === 'due' && !(lead.rb && lead.rb <= now)) return false;
  if (state.filter === 'closed' && isOpen(lead)) return false;
  if (state.filter === 'unassigned' && lead.ag) return false;
  const query = state.search.trim().toLocaleLowerCase('fr');
  if (query && !`${lead.n} ${lead.p} ${lead.e} ${lead.data.postalCode || ''}`.toLocaleLowerCase('fr').includes(query)) return false;
  return true;
}

function renderLeadList() {
  const counts = {
    open: state.leads.filter(isOpen).length,
    due: state.leads.filter((lead) => lead.rb && lead.rb <= Date.now()).length,
    closed: state.leads.filter((lead) => !isOpen(lead)).length
  };
  if (['manager', 'admin'].includes(state.user.role)) {
    counts.unassigned = state.leads.filter((lead) => !lead.ag && isOpen(lead)).length;
  }
  const filters = [['open', 'À traiter'], ['due', 'Rappels dus'], ['closed', 'Terminés']];
  if (state.user.role !== 'agent') filters.push(['unassigned', 'Non attribués']);
  const leads = state.leads.filter(leadMatchesFilter);
  return `
    <section class="panel">
      <div class="section-head"><h2>${state.user.role === 'agent' ? 'Ma file de travail' : 'File des leads'}</h2>
        <button class="secondary" data-action="refresh">Actualiser</button>
      </div>
      <div class="chips">
        ${filters.map(([id, label]) => `<button class="chip ${state.filter === id ? 'active' : ''}" data-filter="${id}">${label} · ${counts[id] ?? 0}</button>`).join('')}
      </div>
      <input id="lead-search" type="search" value="${escapeHtml(state.search)}" placeholder="Rechercher un nom, numéro, e-mail ou code postal" aria-label="Rechercher des leads" style="width:100%">
      <div class="lead-list" style="margin-top:8px">
        ${leads.length ? leads.map((lead) => `
          <div class="lead-item ${lead.id === state.selectedId ? 'selected' : ''}" data-lead="${lead.id}" tabindex="0" role="button" aria-pressed="${lead.id === state.selectedId}">
            <div><strong>${escapeHtml(lead.n || lead.p)}</strong><small>${escapeHtml(lead.p)} · ${escapeHtml(lead.data.postalCode || '')}</small>${state.user.role !== 'agent' ? `<small>${escapeHtml(lead.agentName || 'Non attribué')}</small>` : ''}</div>
            <div style="text-align:right">
              <span class="badge ${lead.rb && lead.rb <= Date.now() ? 'due' : lead.st ? '' : 'neutral'}" style="${lead.statusColor ? `background:${escapeHtml(lead.statusColor)}` : ''}">${escapeHtml(lead.statusLabel || 'Nouveau')}</span>
              ${lead.rb ? `<small>${dateTime(lead.rb)}</small>` : ''}
              <small>${lead.calls.length} appel(s)</small>
            </div>
          </div>`).join('') : '<div class="empty">Aucun lead dans cette vue.</div>'}
      </div>
    </section>`;
}

function renderLeadDetail(lead) {
  if (!lead) return '<section class="panel empty"><strong>Sélectionnez un lead</strong><br>Les leads qui vous sont attribués apparaîtront ici.</section>';
  const data = lead.data || {};
  const info = [
    ['Fournisseur actuel', data.currentProvider],
    ['Habitation', data.habitation],
    ['Intérêt fibre', data.fiberInterest],
    ['Éligibilité fibre', data.fiberEligibility],
    ['Âge', data.age],
    ['E-mail', lead.e],
    ['Adresse', `${data.address || ''} ${data.postalCode || ''}`.trim()],
    ['Reçu le', dateTime(lead.ts)],
    ['Agent', lead.agentName || 'Non attribué']
  ];
  const activeCall = lead.calls.find((call) => !call.e);
  const activeCallIsMine = activeCall && activeCall.actorId === state.user.id;
  const scheme = state.settings.phoneScheme || 'tel';
  const phoneDigits = String(lead.p || '').replace(/\D/g, '');
  const dialHref = scheme === 'none' ? '' : `${scheme}:${phoneDigits}`;
  const managerControls = state.user.role !== 'agent' ? `
    <div class="row" style="margin:12px 0">
      <label>Attribuer à
        <select data-action="assign" data-lead-id="${lead.id}">
          <option value="">Non attribué</option>
          ${state.agents.map((agent) => `<option value="${agent.id}" ${agent.id === lead.ag ? 'selected' : ''}>${escapeHtml(agent.name)}</option>`).join('')}
        </select>
      </label>
    </div>` : '';
  const callControls = activeCall
    ? activeCallIsMine ? `
      <div class="panel" style="background:#effaf5;margin:12px 0">
        <strong>Appel en cours</strong> · <span data-timer="${activeCall.t}">…</span>
        <div class="row" style="margin-top:8px">
          ${dialHref ? `<a class="button call-button" href="${escapeHtml(dialHref)}">Ouvrir le téléphone</a>` : `<button class="secondary" data-action="copy-phone" data-phone="${escapeHtml(phoneDigits)}">Copier le numéro</button>`}
          <button class="danger" data-action="cancel-call" data-lead-id="${lead.id}" data-call-id="${activeCall.id}">Interrompre l’appel</button>
        </div>
        <h3>Résultat de l’appel</h3>
        <div class="status-grid">
          ${state.statuses.filter((status) => status.active).map((status) => `<button class="status-button" style="--status-color:${escapeHtml(status.color)}" data-action="choose-status" data-status="${escapeHtml(status.code)}">${escapeHtml(status.label)}</button>`).join('')}
        </div>
        ${state.pendingStatus ? renderFinishForm(lead, state.pendingStatus) : '<p class="hint">Choisissez le résultat pour enregistrer l’appel et son heure de fin.</p>'}
      </div>` : `<p class="hint">Un appel est déjà en cours par ${escapeHtml(activeCall.by)}.</p>`
    : lead.st && lead.statusKind !== 'retry'
      ? '<p class="hint">Ce lead est clôturé; il ne peut plus être appelé.</p>'
      : `<button class="call-button" data-action="start-call" data-lead-id="${lead.id}">📞 Démarrer un appel</button>`;
  const history = [
    ...lead.calls.map((call) => ({
      time: call.t, type: 'call', text: `${call.statusLabel}${call.sr ? ` · ${call.sr}` : ''}${call.c ? ` · ${call.c}` : ''}`,
      actor: call.by, started: call.t, ended: call.e, cancelled: call.cancelled
    })),
    ...lead.notes.map((note) => ({ time: note.created_at, type: 'note', text: note.body, actor: note.actor_name }))
  ].sort((a, b) => b.time - a.time);

  return `
    <section class="panel">
      <div class="section-head">
        <div><h2>${escapeHtml(lead.n || lead.p)}</h2><div class="muted">${escapeHtml(lead.p)} ${lead.e ? `· ${escapeHtml(lead.e)}` : ''}</div></div>
        <span class="badge" style="background:${escapeHtml(lead.statusColor || '#8a94a6')}">${escapeHtml(lead.statusLabel || 'Nouveau')}</span>
      </div>
      ${managerControls}
      <div class="info-grid">${info.map(([label, value]) => `<div class="info-cell"><span>${escapeHtml(label)}</span>${escapeHtml(value || '—')}</div>`).join('')}</div>
      <div class="row">${callControls}</div>
      <h3>Ajouter une note</h3>
      <form data-form="note" data-lead-id="${lead.id}">
        <textarea name="body" rows="2" maxlength="2000" placeholder="Note de suivi, contexte ou prochaine action…" required></textarea>
        <button type="submit" style="margin-top:7px">Enregistrer la note</button>
      </form>
      <div class="history"><strong>Historique du lead</strong>
        ${history.length ? history.map((item) => `
          <div class="history-item">
            <strong>${item.type === 'call' ? 'Appel' : 'Note'}</strong> · ${dateTime(item.time)} · ${escapeHtml(item.actor)}
            ${item.type === 'call' && item.ended && !item.cancelled ? ` · ${Math.max(1, Math.round((item.ended - item.started) / 60000))} min` : ''}
            <div>${escapeHtml(item.text)}</div>
          </div>`).join('') : '<div class="muted">Aucune activité enregistrée.</div>'}
      </div>
    </section>`;
}

function renderFinishForm(lead, code) {
  const status = state.statuses.find((item) => item.code === code);
  if (!status) return '';
  const retry = status.kind === 'retry';
  const showReason = status.label.toLocaleLowerCase('fr').includes('cible');
  return `
    <form data-form="finish-call" data-lead-id="${lead.id}" data-status-code="${escapeHtml(code)}">
      ${retry ? `<label>Date et heure du rappel<input name="callbackAt" type="datetime-local" min="${localInputTime(Date.now() + 60000)}" value="${localInputTime(Date.now() + 60 * 60 * 1000)}" required></label>` : ''}
      ${showReason ? `<label style="margin-top:8px">Motif (facultatif)<input name="substatus" maxlength="100" placeholder="Précisez le motif"></label>` : ''}
      <label style="margin-top:8px">Commentaire (facultatif)<textarea name="comment" rows="2" maxlength="2000" placeholder="Résumé de l’échange"></textarea></label>
      <div class="row" style="margin-top:8px">
        <button type="submit">Enregistrer le résultat</button>
        <button type="button" class="secondary" data-action="clear-status">Annuler</button>
      </div>
    </form>`;
}

function renderLeads() {
  if (state.user.role !== 'agent') {
    const overview = state.overview || { total: 0, unassigned: 0, callbacks_due: 0, calls: 0 };
    $('#app').innerHTML = `
      <div class="kpis">
        ${[
          ['Leads', overview.total, '#315efb'],
          ['Non attribués', overview.unassigned, '#c77918'],
          ['Rappels dus', overview.callbacks_due, '#b02a37'],
          ['Appels enregistrés', overview.calls, '#138a63']
        ].map(([label, value, color]) => `<div class="kpi" style="--kpi-color:${color}"><div class="label">${label}</div><div class="value">${Number(value || 0).toLocaleString('fr-FR')}</div></div>`).join('')}
      </div>
      <section class="panel">
        <div class="section-head"><div><h2>Importer des leads</h2><p class="hint">Excel ou CSV. Les doublons sont ignorés par numéro de téléphone.</p></div>
          <button class="secondary" data-action="distribute">Répartir les non attribués</button>
        </div>
        <form data-form="import" class="row"><input type="file" name="file" accept=".xlsx,.xls,.csv" required><button type="submit">Importer le fichier</button><span class="muted" data-import-message></span></form>
      </section>
      <div class="work-grid">${renderLeadList()}<div id="lead-detail">${renderLeadDetail(state.leads.find((lead) => lead.id === state.selectedId))}</div></div>`;
  } else {
    const mine = state.leads;
    const due = mine.filter((lead) => lead.rb && lead.rb <= Date.now()).length;
    $('#app').innerHTML = `
      <div class="kpis">
        ${[
          ['À traiter', mine.filter(isOpen).length, '#315efb'],
          ['Rappels dus', due, '#b02a37'],
          ['Appels consignés', mine.reduce((sum, lead) => sum + lead.calls.filter((call) => call.e && !call.cancelled).length, 0), '#0e7c86'],
          ['Ventes', mine.reduce((sum, lead) => sum + lead.calls.filter((call) => call.s === 'sale').length, 0), '#138a63']
        ].map(([label, value, color]) => `<div class="kpi" style="--kpi-color:${color}"><div class="label">${label}</div><div class="value">${Number(value).toLocaleString('fr-FR')}</div></div>`).join('')}
      </div>
      <div class="work-grid">${renderLeadList()}<div id="lead-detail">${renderLeadDetail(state.leads.find((lead) => lead.id === state.selectedId))}</div></div>`;
  }
  updateTimers();
}

function renderOverview() {
  const data = state.overview || {};
  $('#app').innerHTML = `
    <section class="panel">
      <div class="section-head"><div><h2>Pilotage</h2><p class="hint">Vue opérationnelle du traitement et des attributions.</p></div><button class="secondary" data-action="refresh">Actualiser</button></div>
      <div class="kpis">
        ${[
          ['Total leads', data.total || 0, '#315efb'],
          ['Non attribués', data.unassigned || 0, '#c77918'],
          ['Rappels en retard', data.callbacks_due || 0, '#b02a37'],
          ['Appels clôturés', data.calls || 0, '#138a63']
        ].map(([label, value, color]) => `<div class="kpi" style="--kpi-color:${color}"><div class="label">${label}</div><div class="value">${Number(value).toLocaleString('fr-FR')}</div></div>`).join('')}
      </div>
    </section>
    <div class="dashboard-grid">
      <section class="panel"><h2>Statuts actuels</h2><div class="scroll"><table><thead><tr><th>Statut</th><th>Nombre</th></tr></thead><tbody>
        ${(data.byStatus || []).map((row) => `<tr><td>${escapeHtml(row.label)}</td><td>${Number(row.total).toLocaleString('fr-FR')}</td></tr>`).join('') || '<tr><td colspan="2">Aucun lead importé.</td></tr>'}
      </tbody></table></div></section>
      <section class="panel"><h2>Suivi par agent</h2><div class="scroll"><table><thead><tr><th>Agent</th><th>Attribués</th><th>À traiter</th><th>Appels</th><th>Ventes</th></tr></thead><tbody>
        ${(data.agents || []).map((agent) => `<tr><td>${escapeHtml(agent.name)}</td><td>${agent.assigned}</td><td>${agent.open || 0}</td><td>${agent.calls}</td><td>${agent.sales || 0}</td></tr>`).join('') || '<tr><td colspan="5">Aucun compte agent actif.</td></tr>'}
      </tbody></table></div></section>
    </div>`;
}

function renderUsers() {
  $('#app').innerHTML = `
    ${state.tempCredential ? `<section class="panel" role="status">
      <h2>Accès temporaire prêt pour ${escapeHtml(state.tempCredential.email)}</h2>
      <p class="hint">Transmettez ce mot de passe à la personne de façon sécurisée. Il devra être remplacé à sa première connexion; il ne sera plus affiché après fermeture de cette page.</p>
      <div class="row"><code>${escapeHtml(state.tempCredential.password)}</code>
        <button class="secondary" data-action="copy-temp-password">Copier</button>
        <button class="secondary" data-action="hide-temp-password">Masquer</button>
      </div>
    </section>` : ''}
    <section class="panel">
      <h2>Créer un compte</h2><p class="hint">Un mot de passe temporaire unique sera généré; la personne devra en choisir un nouveau à sa première connexion.</p>
      <form data-form="create-user" class="form-grid">
        <label>Nom affiché<input name="name" maxlength="100" required></label>
        <label>Adresse e-mail<input name="email" type="email" maxlength="254" required></label>
        <label>Rôle<select name="role"><option value="agent">Agent</option><option value="manager">Responsable</option><option value="admin">Administrateur</option></select></label>
        <button type="submit">Créer le compte</button>
      </form>
    </section>
    <section class="panel"><div class="section-head"><h2>Comptes existants</h2><button class="secondary" data-action="refresh">Actualiser</button></div>
      <div class="scroll"><table><thead><tr><th>Nom / e-mail</th><th>Rôle</th><th>Actif</th><th>Actions</th></tr></thead><tbody>
        ${state.users.map((user) => `<tr data-user-row="${user.id}">
          <td><strong>${escapeHtml(user.name)}</strong><br><span class="muted">${escapeHtml(user.email)}</span></td>
          <td><select class="table-controls" data-user-role><option value="agent" ${user.role === 'agent' ? 'selected' : ''}>Agent</option><option value="manager" ${user.role === 'manager' ? 'selected' : ''}>Responsable</option><option value="admin" ${user.role === 'admin' ? 'selected' : ''}>Administrateur</option></select></td>
          <td><input type="checkbox" data-user-active ${user.active ? 'checked' : ''} aria-label="Compte actif"></td>
          <td class="row">
            <button data-action="save-user" data-user-id="${user.id}">Enregistrer</button>
            <button class="secondary" data-action="reset-user-password" data-user-id="${user.id}" ${user.id === state.user.id ? 'disabled' : ''}>Générer un accès temporaire</button>
          </td>
        </tr>`).join('')}
      </tbody></table></div>
    </section>`;
}

function renderSettings() {
  $('#app').innerHTML = `
    <section class="panel">
      <h2>Statuts d’appel</h2>
      <p class="hint">Les statuts de relance demandent une date future. Un statut utilisé dans l’historique doit être désactivé plutôt que supprimé.</p>
      <div class="scroll"><table><thead><tr><th>Libellé</th><th>Type</th><th>Décroché</th><th>Couleur</th><th>Actif</th></tr></thead><tbody>
        ${state.statuses.map((status) => statusRow(status)).join('')}
        ${state.inactiveStatuses?.map((status) => statusRow(status)).join('') || ''}
      </tbody></table></div>
      <form data-form="add-status" class="row" style="margin-top:12px">
        <input name="label" maxlength="60" placeholder="Nouveau statut" required>
        <select name="kind"><option value="final">Terminé</option><option value="retry">À relancer</option></select>
        <label class="check"><input name="connected" type="checkbox"> Décroché</label>
        <input name="color" type="color" value="#315efb" aria-label="Couleur du statut">
        <button type="submit">Ajouter</button>
      </form>
      <button style="margin-top:12px" data-action="save-statuses">Enregistrer les statuts</button>
    </section>
    <section class="panel">
      <h2>Configuration des appels</h2>
      <form data-form="settings" class="row">
        <label>Lien vers le téléphone<select name="phoneScheme">
          <option value="tel" ${state.settings.phoneScheme === 'tel' ? 'selected' : ''}>tel:</option>
          <option value="sip" ${state.settings.phoneScheme === 'sip' ? 'selected' : ''}>sip:</option>
          <option value="callto" ${state.settings.phoneScheme === 'callto' ? 'selected' : ''}>callto:</option>
          <option value="none" ${state.settings.phoneScheme === 'none' ? 'selected' : ''}>Copier le numéro uniquement</option>
        </select></label>
        <button type="submit">Enregistrer</button>
      </form>
    </section>`;
}

function statusRow(status) {
  return `<tr data-status-row="${escapeHtml(status.code)}">
    <td><input data-status-label value="${escapeHtml(status.label)}" maxlength="60"></td>
    <td><select data-status-kind><option value="final" ${status.kind === 'final' ? 'selected' : ''}>Terminé</option><option value="retry" ${status.kind === 'retry' ? 'selected' : ''}>À relancer</option></select></td>
    <td><input data-status-connected type="checkbox" ${status.connected ? 'checked' : ''} aria-label="Décroché"></td>
    <td><input data-status-color type="color" value="${escapeHtml(status.color)}" aria-label="Couleur"></td>
    <td><input data-status-active type="checkbox" ${status.active ? 'checked' : ''} aria-label="Statut actif"></td>
  </tr>`;
}

function renderAccount() {
  $('#app').innerHTML = `
    <section class="panel" style="max-width:600px">
      <h2>Changer mon mot de passe</h2>
      <form data-form="change-password" class="form-grid" style="grid-template-columns:1fr">
        <label>Mot de passe actuel<input name="currentPassword" type="password" autocomplete="current-password" required></label>
        <label>Nouveau mot de passe<input name="password" type="password" minlength="8" autocomplete="new-password" required></label>
        <label>Confirmer le nouveau mot de passe<input name="confirmation" type="password" minlength="8" autocomplete="new-password" required></label>
        <button type="submit">Mettre à jour</button>
      </form>
    </section>`;
}

function updateTimers() {
  $$('[data-timer]').forEach((timer) => {
    const seconds = Math.max(0, Math.floor((Date.now() - Number(timer.dataset.timer)) / 1000));
    timer.textContent = `⏱ ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  });
}

function normalizedHeaders(row) {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [
    key.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[\s_-]+/g, ''),
    value
  ]));
}

function importValue(row, ...keys) {
  const normalized = normalizedHeaders(row);
  for (const key of keys) {
    const lookup = key.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[\s_-]+/g, '');
    const value = normalized[lookup];
    if (value !== undefined && value !== null && value !== '') return String(value).trim();
  }
  return '';
}

async function parseImport(file) {
  if (!window.XLSX) throw new Error('Le module Excel ne s’est pas chargé. Vérifiez la connexion Internet puis réessayez.');
  const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
  const sheet = workbook.Sheets.Tabelle1 || workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) throw new Error('Le fichier ne contient aucune feuille de calcul.');
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '', raw: false });
  return rows.map((row) => {
    const first = importValue(row, 'firstname', 'prenom', 'first name');
    const last = importValue(row, 'lastname', 'nom', 'last name');
    return {
      name: `${first} ${last}`.trim() || importValue(row, 'name', 'nom complet'),
      phone: importValue(row, 'phone1', 'telephone', 'phone', 'gsm', 'mobile'),
      email: importValue(row, 'email', 'e-mail'),
      agentName: importValue(row, 'agent'),
      receivedAt: importValue(row, 'timestamp', 'date'),
      data: {
        age: importValue(row, 'age'),
        postalCode: importValue(row, 'postcode', 'code postal'),
        address: importValue(row, 'address1', 'adresse'),
        habitation: importValue(row, 'type_habitation', 'habitation'),
        currentProvider: importValue(row, 'current_provider', 'fournisseur actuel'),
        fiberInterest: importValue(row, 'fiber_offer_interest', 'interet fibre'),
        fiberEligibility: importValue(row, 'fiber_eligibility', 'eligibilite fibre'),
        sourceStatus: importValue(row, 'commentaires', 'statut', 'statuts')
      }
    };
  }).filter((lead) => lead.phone);
}

document.addEventListener('click', async (event) => {
  const tab = event.target.closest('[data-tab]');
  if (tab) {
    if (tab.dataset.tab !== 'users') state.tempCredential = null;
    state.tab = tab.dataset.tab;
    state.pendingStatus = '';
    render();
    return;
  }
  const leadItem = event.target.closest('[data-lead]');
  if (leadItem) {
    state.selectedId = leadItem.dataset.lead;
    state.pendingStatus = '';
    renderLeads();
    return;
  }
  const filter = event.target.closest('[data-filter]');
  if (filter) {
    state.filter = filter.dataset.filter;
    renderLeads();
    return;
  }
  const button = event.target.closest('[data-action]');
  if (!button) return;
  try {
    const { action } = button.dataset;
    if (action === 'logout') {
      await api('/api/logout', { method: 'POST' });
      state.user = null;
      state.csrf = '';
      state.tempCredential = null;
      render();
    } else if (action === 'refresh') {
      await refreshData();
    } else if (action === 'start-call') {
      const call = await api(`/api/leads/${button.dataset.leadId}/calls/start`, { method: 'POST', body: {} });
      toast('Appel démarré : l’heure est enregistrée.');
      await refreshData();
      state.activeCallId = call.id;
    } else if (action === 'cancel-call') {
      await api(`/api/leads/${button.dataset.leadId}/calls/${button.dataset.callId}/cancel`, { method: 'POST', body: {} });
      state.pendingStatus = '';
      toast('Appel interrompu; il reste visible dans l’historique.');
      await refreshData();
    } else if (action === 'choose-status') {
      state.pendingStatus = button.dataset.status;
      renderLeads();
    } else if (action === 'clear-status') {
      state.pendingStatus = '';
      renderLeads();
    } else if (action === 'distribute') {
      const result = await api('/api/leads/distribute', { method: 'POST', body: {} });
      toast(`${result.assigned} lead(s) attribué(s).`);
      await refreshData();
    } else if (action === 'assign') {
      await api(`/api/leads/${button.dataset.leadId}/assign`, { method: 'POST', body: { agentId: button.value || null } });
      toast('Attribution enregistrée.');
      await refreshData();
    } else if (action === 'save-user') {
      const row = button.closest('[data-user-row]');
      const payload = {
        role: $('[data-user-role]', row).value,
        active: $('[data-user-active]', row).checked
      };
      await api(`/api/users/${button.dataset.userId}`, { method: 'PATCH', body: payload });
      toast('Compte mis à jour.');
      await refreshData();
    } else if (action === 'reset-user-password') {
      const user = state.users.find((item) => item.id === button.dataset.userId);
      const result = await api(`/api/users/${button.dataset.userId}`, {
        method: 'PATCH', body: { resetPassword: true }
      });
      state.tempCredential = { email: user.email, password: result.tempPassword };
      await refreshData();
    } else if (action === 'copy-temp-password') {
      await navigator.clipboard.writeText(state.tempCredential.password);
      toast('Mot de passe temporaire copié.');
    } else if (action === 'hide-temp-password') {
      state.tempCredential = null;
      renderUsers();
    } else if (action === 'save-statuses') {
      const statuses = $$('[data-status-row]').map((row) => ({
        code: row.dataset.statusRow,
        label: $('[data-status-label]', row).value,
        kind: $('[data-status-kind]', row).value,
        connected: $('[data-status-connected]', row).checked,
        color: $('[data-status-color]', row).value,
        active: $('[data-status-active]', row).checked
      }));
      await api('/api/statuses', { method: 'PUT', body: { statuses } });
      toast('Statuts enregistrés.');
      await refreshData();
    } else if (action === 'copy-phone') {
      await navigator.clipboard.writeText(button.dataset.phone);
      toast('Numéro copié.');
    }
  } catch (error) {
    toast(error.message, true);
  }
});

document.addEventListener('input', (event) => {
  if (event.target.id === 'lead-search') {
    const cursor = event.target.selectionStart;
    state.search = event.target.value;
    renderLeads();
    const input = $('#lead-search');
    input.focus();
    input.setSelectionRange(cursor, cursor);
  }
});

document.addEventListener('submit', async (event) => {
  const form = event.target.closest('[data-form]');
  if (!form) return;
  event.preventDefault();
  const data = new FormData(form);
  const submitButton = $('button[type="submit"]', form);
  if (submitButton) submitButton.disabled = true;
  try {
    if (form.dataset.form === 'login') {
      const login = await api('/api/login', { method: 'POST', body: { email: data.get('email'), password: data.get('password') } });
      state.user = login.user;
      state.csrf = login.csrf;
      state.tab = 'leads';
      state.filter = 'open';
      if (state.user.mustChangePassword) {
        render();
        return;
      }
      await refreshData({ keepSelection: false });
    } else if (form.dataset.form === 'import') {
      const file = data.get('file');
      if (!file || !file.size) throw new Error('Choisissez un fichier à importer.');
      const leads = await parseImport(file);
      if (!leads.length) throw new Error('Aucun numéro de téléphone valide trouvé.');
      const result = await api('/api/leads/import', { method: 'POST', body: { leads } });
      toast(`Import terminé : ${result.imported} ajouté(s), ${result.duplicates} doublon(s) ou ligne(s) sans numéro ignoré(s).`);
      await refreshData({ keepSelection: false });
    } else if (form.dataset.form === 'finish-call') {
      const leadId = form.dataset.leadId;
      const lead = state.leads.find((item) => item.id === leadId);
      const activeCall = lead?.calls.find((call) => !call.e && call.actorId === state.user.id);
      if (!activeCall) throw new Error('Aucun appel en cours à clôturer.');
      const callbackValue = data.get('callbackAt');
      await api(`/api/leads/${leadId}/calls/${activeCall.id}/finish`, {
        method: 'POST',
        body: {
          statusCode: form.dataset.statusCode,
          callbackAt: callbackValue ? new Date(callbackValue).getTime() : null,
          substatus: data.get('substatus') || '',
          comment: data.get('comment') || ''
        }
      });
      state.pendingStatus = '';
      toast('Résultat et heure de fin enregistrés.');
      await refreshData();
    } else if (form.dataset.form === 'note') {
      await api(`/api/leads/${form.dataset.leadId}/notes`, { method: 'POST', body: { body: data.get('body') } });
      toast('Note enregistrée.');
      await refreshData();
    } else if (form.dataset.form === 'create-user') {
      const result = await api('/api/users', {
        method: 'POST',
        body: {
          name: data.get('name'), email: data.get('email'),
          role: data.get('role')
        }
      });
      state.tempCredential = { email: data.get('email'), password: result.tempPassword };
      toast('Compte créé. Communiquez le mot de passe temporaire de façon sécurisée.');
      await refreshData();
    } else if (form.dataset.form === 'add-status') {
      const label = String(data.get('label')).trim();
      const base = label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'statut';
      let code = base;
      while (state.statuses.some((status) => status.code === code)) code = `${base}_${Math.random().toString(36).slice(2, 6)}`;
      const statuses = [
        ...state.statuses.map((status) => ({
          code: status.code, label: status.label, kind: status.kind,
          connected: status.connected, color: status.color, active: status.active
        })),
        {
          code, label, kind: data.get('kind'), connected: data.get('connected') === 'on',
          color: data.get('color'), active: true
        }
      ];
      await api('/api/statuses', { method: 'PUT', body: { statuses } });
      toast('Statut ajouté.');
      await refreshData();
    } else if (form.dataset.form === 'settings') {
      await api('/api/settings', { method: 'PUT', body: { phoneScheme: data.get('phoneScheme') } });
      toast('Paramètres enregistrés.');
      await refreshData();
    } else if (form.dataset.form === 'change-password') {
      if (data.get('password') !== data.get('confirmation')) throw new Error('Les mots de passe ne correspondent pas.');
      await api('/api/me/password', {
        method: 'POST',
        body: { currentPassword: data.get('currentPassword'), password: data.get('password') }
      });
      toast('Mot de passe mis à jour. Les autres sessions ont été fermées.');
      form.reset();
    } else if (form.dataset.form === 'first-password') {
      if (data.get('password') !== data.get('confirmation')) throw new Error('Les mots de passe ne correspondent pas.');
      await api('/api/me/password', { method: 'POST', body: { password: data.get('password') } });
      state.user.mustChangePassword = false;
      state.tab = 'leads';
      toast('Mot de passe défini. Bienvenue dans l’application.');
      await refreshData({ keepSelection: false });
    }
  } catch (error) {
    if (form.dataset.form === 'login') renderLogin(error.message);
    else toast(error.message, true);
  } finally {
    if (submitButton?.isConnected) submitButton.disabled = false;
  }
});

document.addEventListener('change', (event) => {
  if (event.target.matches('[data-action="assign"]')) {
    const select = event.target;
    api(`/api/leads/${select.dataset.leadId}/assign`, {
      method: 'POST', body: { agentId: select.value || null }
    }).then(async () => {
      toast('Attribution enregistrée.');
      await refreshData();
    }).catch((error) => toast(error.message, true));
  }
});

async function init() {
  try {
    const session = await api('/api/session');
    state.user = session.user;
    state.csrf = session.csrf;
    if (!state.user) {
      renderLogin();
      return;
    }
    if (state.user.mustChangePassword) {
      render();
      return;
    }
    await refreshData({ keepSelection: false });
  } catch (error) {
    $('#app').innerHTML = `<section class="panel error" role="alert">${escapeHtml(error.message)} Rechargez la page ou contactez votre administrateur.</section>`;
  }
}

setInterval(updateTimers, 1000);
init();
