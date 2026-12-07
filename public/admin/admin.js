'use strict';

document.addEventListener('DOMContentLoaded', () => {
  const dateInput = document.getElementById('date-stats');
  const btnCharger = document.getElementById('btn-charger');
  const tbody = document.getElementById('stats-body');
  
  const btnPurge = document.getElementById('btn-purge');
  const delaiInput = document.getElementById('delai-abandon');
  const actionMessage = document.getElementById('action-message');

  // Set today's date as default
  const today = new Date().toISOString().split('T')[0];
  dateInput.value = today;

  // Les durées renvoyées par /api/stats sont exprimées en MINUTES (fractionnaires).
  function formaterDuree(minutes) {
    if (minutes === null || minutes === undefined) return '—';
    const totalSec = Math.round(minutes * 60);
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m}m ${s.toString().padStart(2, '0')}s`;
  }

  // Indicateurs globaux de la journée (moyennes pondérées par le nombre de tickets).
  function majKpis(stats) {
    const total = stats.reduce((n, s) => n + (s.nbTickets || 0), 0);
    const moyenne = (cle) => {
      let somme = 0, poids = 0;
      stats.forEach(s => { if (s[cle] != null) { somme += s[cle] * s.nbTickets; poids += s.nbTickets; } });
      return poids ? somme / poids : null;
    };
    document.getElementById('kpi-tickets').textContent = total;
    document.getElementById('kpi-attente').textContent = formaterDuree(moyenne('attenteMoy'));
    document.getElementById('kpi-traitement').textContent = formaterDuree(moyenne('traitementMoy'));
    document.getElementById('kpi-services').textContent = stats.length;
  }

  let sessionTerminee = false; // session expirée : arrête les actualisations automatiques
  let dateAffichee = null;
  let derniereDemandeStats = 0;
  let chiffresAffiches = false;

  /** Affiche les statistiques de la date choisie. */
  function chargerStats() {
    dateAffichee = dateInput.value;
    chiffresAffiches = false;
    tbody.innerHTML = '<tr><td colspan="4" class="empty-state">Chargement...</td></tr>';
    return lireStats();
  }

  // Actualisation automatique de la date affichée (et non de celle en cours de
  // saisie). Regroupe les événements rapprochés.
  let timerStats = null;
  function actualiserStats() {
    if (timerStats || sessionTerminee) return;
    timerStats = setTimeout(() => { timerStats = null; lireStats(); }, 300);
  }

  /** En cas d'erreur, garde les chiffres de cette date s'ils sont déjà affichés. */
  async function lireStats() {
    const demande = ++derniereDemandeStats;
    try {
      const stats = await API.get(`/api/stats?date=${dateAffichee}`);
      const services = await API.get('/api/services').catch(() => []);
      if (demande !== derniereDemandeStats) return; // une demande plus récente est en cours
      const libelles = Object.fromEntries(services.map(x => [x.code, x.libelle]));
      majKpis(stats || []);
      chiffresAffiches = true;

      if (!stats || stats.length === 0) {
        tbody.innerHTML = '<tr><td colspan="4" class="empty-state">Aucune donnée pour cette date.</td></tr>';
        return;
      }
      
      tbody.innerHTML = '';
      stats.forEach(s => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td><span class="svc-cell">
            <span class="pastille"><svg class="ico"><use href="/shared/icones.svg#${iconeService(s.codeService)}"/></svg></span>
            <span><strong>${libelles[s.codeService] || s.codeService}</strong> <span class="item-subtitle">${s.codeService}</span></span>
          </span></td>
          <td class="num">${s.nbTickets}</td>
          <td class="num">${formaterDuree(s.attenteMoy)}</td>
          <td class="num">${formaterDuree(s.traitementMoy)}</td>
        `;
        tbody.appendChild(tr);
      });
    } catch (e) {
      console.error(e);
      if (e.statut === 401) sessionTerminee = true;
      if (chiffresAffiches || demande !== derniereDemandeStats) return;
      majKpis([]);
      tbody.innerHTML = '<tr><td colspan="4" class="empty-state texte-erreur">Erreur lors du chargement des statistiques.</td></tr>';
    }
  }

  async function purgerAbandons() {
    const delai = delaiInput.value;
    btnPurge.disabled = true;
    btnPurge.textContent = 'En cours...';
    actionMessage.textContent = '';
    
    try {
      const res = await fetch('/api/abandons', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ delaiMin: Number(delai) })
      });
      if (!res.ok) throw new Error('Erreur API');
      const data = await res.json();
      
      actionMessage.className = 'action-message ok';
      actionMessage.textContent = `Succès : ${data.nb} ticket(s) abandonné(s) purgé(s).`;
      
      // Refresh stats in case it changed today's data
      if (dateInput.value === today) {
        chargerStats();
      }
    } catch (e) {
      console.error(e);
      actionMessage.className = 'action-message ko';
      actionMessage.textContent = 'Erreur lors de la purge.';
    } finally {
      btnPurge.disabled = false;
      btnPurge.textContent = 'Lancer la purge';
      setTimeout(() => { actionMessage.textContent = ''; }, 5000);
    }
  }

  // Events
  btnCharger.addEventListener('click', chargerStats);
  btnPurge.addEventListener('click', purgerAbandons);

  // --- CRUD LOGIC ---
  const endpoints = {
    services: { url: '/api/services', id: 'code', name: 'libelle', extra: 'dureeCible', listId: 'list-services' },
    agents: { url: '/api/agents', id: 'matricule', name: 'nom', listId: 'list-agents' },
    guichets: { url: '/api/guichets', id: 'numero', name: 'etat', listId: 'list-guichets' }
  };

  async function apiCall(url, method, body) {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.erreur || 'Erreur API');
    return data;
  }

  // Libellés lisibles pour chaque élément du référentiel.
  function titreItem(type, item) {
    if (type === 'guichets') return `Guichet ${item.numero}`;
    return item[endpoints[type].name];
  }
  function sousTitreItem(type, item) {
    if (type === 'services') return `${item.code} · durée cible ${item.dureeCible} min`;
    if (type === 'agents') return `${item.matricule} · ${item.codeDefini ? 'code défini' : 'aucun code : connexion impossible'}`;
    return item.etat === 'ouvert' ? 'Ouvert' : 'Fermé';
  }

  async function loadList(type) {
    const ep = endpoints[type];
    const ul = document.getElementById(ep.listId);
    ul.innerHTML = '<li>Chargement...</li>';
    try {
      const data = await apiCall(ep.url, 'GET');
      ul.innerHTML = '';
      if (!data || data.length === 0) {
        ul.innerHTML = '<li><span class="item-subtitle">Aucun élément</span></li>';
        return;
      }
      data.forEach(item => {
        const li = document.createElement('li');
        li.innerHTML = `
          <div class="item-info">
            <span class="item-title">${titreItem(type, item)}</span>
            <span class="item-subtitle">${sousTitreItem(type, item)}</span>
          </div>
          <div class="item-actions">
            <button class="btn-icone edit" type="button" title="Modifier" aria-label="Modifier"><svg class="ico"><use href="/shared/icones.svg#i-modifier"/></svg></button>
            <button class="btn-icone danger delete" type="button" data-id="${item[ep.id]}" title="Supprimer" aria-label="Supprimer"><svg class="ico"><use href="/shared/icones.svg#i-supprimer"/></svg></button>
          </div>
        `;
        li.querySelector('.edit').addEventListener('click', () => showEditForm(type, item, li));
        li.querySelector('.delete').addEventListener('click', () => deleteItem(type, item[ep.id]));
        ul.appendChild(li);
      });
    } catch (e) {
      console.error(e);
      ul.innerHTML = '<li><span class="item-subtitle texte-erreur">Erreur de chargement</span></li>';
    }
  }

  async function deleteItem(type, id) {
    if (!confirm('Voulez-vous vraiment supprimer cet élément ?')) return;
    try {
      await apiCall(`${endpoints[type].url}/${id}`, 'DELETE');
      loadList(type);
      if (type === 'agents' || type === 'services') loadHabilitations();
    } catch (e) {
      alert(`Impossible de supprimer :\n${e.message}`);
    }
  }

  // Édition inline : remplace la ligne <li> par un formulaire pré-rempli.
  // L'identifiant (code/matricule/numero) n'est pas modifiable (clé primaire).
  function showEditForm(type, item, li) {
    const ep = endpoints[type];
    const id = item[ep.id];

    let inputsHTML = '';
    if (type === 'services') {
      inputsHTML = `
        <input type="text" id="edit-name" value="${item.libelle}" placeholder="Libellé" required>
        <input type="number" id="edit-extra" value="${item.dureeCible}" placeholder="Durée (min)">
      `;
    } else if (type === 'agents') {
      inputsHTML = `
        <input type="text" id="edit-name" value="${item.nom}" placeholder="Nom complet" required>
        <input type="password" id="edit-code" placeholder="Nouveau code (vide = inchangé)" aria-label="Nouveau code du poste" minlength="6" maxlength="64" autocomplete="new-password">
      `;
    } else if (type === 'guichets') {
      inputsHTML = `
        <select id="edit-name">
          <option value="ouvert"${item.etat === 'ouvert' ? ' selected' : ''}>ouvert</option>
          <option value="ferme"${item.etat === 'ferme' ? ' selected' : ''}>ferme</option>
        </select>
      `;
    }

    li.innerHTML = `
      <form class="crud-form">
        <span class="item-subtitle">${titreItem(type, item)}</span>
        ${inputsHTML}
        <div class="crud-form-actions">
          <button type="submit" class="btn btn-primaire btn-s">Enregistrer</button>
          <button type="button" class="btn btn-secondaire btn-s cancel">Annuler</button>
        </div>
      </form>
    `;

    li.querySelector('.cancel').addEventListener('click', () => loadList(type));
    li.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = document.getElementById('edit-name').value;
      const extraInput = document.getElementById('edit-extra');

      const body = {};
      if (type === 'services') {
        body.libelle = name; body.dureeCible = extraInput ? Number(extraInput.value) : undefined;
      } else if (type === 'agents') {
        body.nom = name;
        body.code = document.getElementById('edit-code').value || undefined;
      } else if (type === 'guichets') {
        body.etat = name;
      }

      try {
        await apiCall(`${ep.url}/${id}`, 'PUT', body);
        loadList(type);
        if (type === 'agents' || type === 'services') loadHabilitations();
      } catch (err) {
        alert(err.message);
      }
    });
  }

  function showAddForm(type) {
    const ep = endpoints[type];
    const ul = document.getElementById(ep.listId);
    const existing = ul.querySelector('.crud-form');
    if (existing) return; // already open
    
    const li = document.createElement('li');
    li.style.padding = '4px 0';
    
    let inputsHTML = '';
    if (type === 'services') {
      inputsHTML = `
        <input type="text" id="add-id" placeholder="Code (ex: RET)" required>
        <input type="text" id="add-name" placeholder="Libellé" required>
        <input type="number" id="add-extra" placeholder="Durée (min)" value="5">
      `;
    } else if (type === 'agents') {
      inputsHTML = `
        <input type="text" id="add-id" placeholder="Matricule (ex: A001)" required>
        <input type="text" id="add-name" placeholder="Nom complet" required>
        <input type="password" id="add-code" placeholder="Code du poste (6 caractères min.)" aria-label="Code du poste" minlength="6" maxlength="64" autocomplete="new-password" required>
      `;
    } else if (type === 'guichets') {
      inputsHTML = `
        <input type="number" id="add-id" placeholder="Numéro (ex: 4)" required>
        <select id="add-name">
          <option value="ouvert">ouvert</option>
          <option value="ferme">ferme</option>
        </select>
      `;
    }
    
    li.innerHTML = `
      <form class="crud-form" id="form-add-${type}">
        ${inputsHTML}
        <div class="crud-form-actions">
          <button type="submit" class="btn btn-primaire btn-s">Ajouter</button>
          <button type="button" class="btn btn-secondaire btn-s cancel">Annuler</button>
        </div>
      </form>
    `;
    ul.prepend(li);
    
    li.querySelector('.cancel').addEventListener('click', () => { li.remove(); });
    li.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = document.getElementById('add-id').value;
      const name = document.getElementById('add-name').value;
      const extraInput = document.getElementById('add-extra');
      
      const body = {};
      if (type === 'services') {
        body.code = id; body.libelle = name; body.dureeCible = extraInput ? extraInput.value : undefined;
      } else if (type === 'agents') {
        body.matricule = id; body.nom = name; body.code = document.getElementById('add-code').value;
      } else if (type === 'guichets') {
        body.numero = id; body.etat = name;
      }
      
      try {
        await apiCall(ep.url, 'POST', body);
        loadList(type);
        if (type === 'agents' || type === 'services') loadHabilitations();
      } catch (err) {
        alert(err.message);
      }
    });
  }

  document.getElementById('btn-add-service').addEventListener('click', () => showAddForm('services'));
  document.getElementById('btn-add-agent').addEventListener('click', () => showAddForm('agents'));
  document.getElementById('btn-add-guichet').addEventListener('click', () => showAddForm('guichets'));

  // --- HABILITATIONS (matrice agents × services) ---
  const habilTable = document.getElementById('habil-table');

  async function loadHabilitations() {
    habilTable.innerHTML = '<tbody><tr><td class="empty-state">Chargement...</td></tr></tbody>';
    try {
      const [agents, services, paires] = await Promise.all([
        apiCall('/api/agents', 'GET'),
        apiCall('/api/services', 'GET'),
        apiCall('/api/habilitations', 'GET')
      ]);

      if (!agents.length || !services.length) {
        habilTable.innerHTML = '<tbody><tr><td class="empty-state">Ajoutez au moins un agent et un service.</td></tr></tbody>';
        return;
      }

      // Ensemble des paires existantes pour test O(1).
      const actives = new Set(paires.map(p => `${p.matricule}|${p.codeService}`));

      // En-tête : une colonne par service.
      let html = '<thead><tr><th>Agent</th>';
      services.forEach(s => { html += `<th title="${s.libelle}">${s.code}</th>`; });
      html += '</tr></thead><tbody>';

      // Une ligne par agent, une case à cocher par service.
      agents.forEach(a => {
        html += `<tr><td><strong>${a.nom}</strong> <span class="item-subtitle">${a.matricule}</span></td>`;
        services.forEach(s => {
          const coche = actives.has(`${a.matricule}|${s.code}`) ? 'checked' : '';
          html += `<td class="habil-cell"><input type="checkbox" ${coche}
            data-matricule="${a.matricule}" data-service="${s.code}"></td>`;
        });
        html += '</tr>';
      });
      html += '</tbody>';
      habilTable.innerHTML = html;

      habilTable.querySelectorAll('input[type="checkbox"]').forEach(cb => {
        cb.addEventListener('change', () => toggleHabilitation(cb));
      });
    } catch (e) {
      console.error(e);
      habilTable.innerHTML = '<tbody><tr><td class="empty-state texte-erreur">Erreur lors du chargement.</td></tr></tbody>';
    }
  }

  async function toggleHabilitation(cb) {
    const { matricule, service } = cb.dataset;
    cb.disabled = true;
    try {
      if (cb.checked) {
        await apiCall('/api/habilitations', 'POST', { matricule, codeService: service });
      } else {
        await apiCall(`/api/habilitations/${matricule}/${service}`, 'DELETE');
      }
    } catch (e) {
      cb.checked = !cb.checked; // rollback visuel
      alert(`Échec : ${e.message}`);
    } finally {
      cb.disabled = false;
    }
  }

  // --- TICKETS EN TRAITEMENT (clôture par le responsable) ---
  const ouvertsBody = document.getElementById('ouverts-body');

  function messageOuverts(texte) {
    ouvertsBody.innerHTML = '<tr><td colspan="6" class="empty-state"></td></tr>';
    ouvertsBody.querySelector('td').textContent = texte;
  }

  let dernierChargement = 0;

  async function chargerOuverts() {
    if (sessionTerminee) return;
    const chargement = ++dernierChargement;
    try {
      const tickets = await API.get('/api/tickets/ouverts');
      if (chargement !== dernierChargement) return; // une demande plus récente est en cours
      if (!tickets.length) return messageOuverts('Aucun ticket en traitement.');
      ouvertsBody.innerHTML = '';
      tickets.forEach(t => {
        const numero = String(t.numero).padStart(3, '0');
        const appel = new Date(t.heureAppel).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
        const tr = document.createElement('tr');
        [numero, t.codeService, t.nomAgent || '—', t.guichet ?? '—', appel].forEach(v => {
          tr.insertCell().textContent = v;
        });
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-secondaire btn-s';
        btn.textContent = 'Clôturer';
        btn.addEventListener('click', () => cloturerOuvert(t, numero, btn));
        const cellule = tr.insertCell();
        cellule.className = 'num';
        cellule.appendChild(btn);
        ouvertsBody.appendChild(tr);
      });
    } catch (e) {
      // Session expirée : ne plus redemander (la redirection est déjà lancée).
      if (e.statut === 401) sessionTerminee = true;
      if (chargement === dernierChargement) messageOuverts(`Erreur : ${e.message}`);
    }
  }

  async function cloturerOuvert(t, numero, btn) {
    const agent = t.nomAgent ? ` (${t.nomAgent})` : '';
    if (!confirm(`Clôturer le ticket ${numero}${agent} ?\nVérifiez que le client n'est plus au guichet.`)) return;
    btn.disabled = true;
    try {
      await apiCall(`/api/tickets/${t.date}/${t.numero}/cloturer`, 'POST');
      actualiserStats();
    } catch (e) {
      alert(e.message);
    }
    chargerOuverts();
  }

  // Temps réel : la liste suit les débuts et fins de traitement, les statistiques
  // suivent les clôtures de la date affichée. « bienvenue » (connexion ou
  // reconnexion) rattrape les changements manqués.
  connecterTempsReel(
    (ev) => {
      if (['bienvenue', 'traitement', 'cloture'].includes(ev.type)) chargerOuverts();
      if (ev.type === 'bienvenue' || (ev.type === 'cloture' && ev.ticket.date === dateAffichee)) actualiserStats();
    },
    null,
    () => { chargerOuverts(); actualiserStats(); } // repli polling 2 s
  );

  // Initial load
  chargerOuverts();
  chargerStats();
  loadList('services');
  loadList('agents');
  loadList('guichets');
  loadHabilitations();
});
