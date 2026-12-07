/* =====================================================================
   IHM Poste agent — logique d'écran (maquettes 4.1/4.2, séquence n°1).
   L'agent se connecte avec son matricule et son code ; le poste a un guichet.
   Actions : appelerSuivant(matricule, guichet), debuterTraitement(num)
   et cloturerTicket(num).
   Rafraîchit sa file à chaque événement temps réel (push), sinon polling.
   ===================================================================== */
const $ = (sel) => document.querySelector(sel);
const params = new URLSearchParams(location.search);

let agent = null; // agent connecté : { matricule, nom, services }
let guichet = Number(params.get('guichet') || localStorage.getItem('guichet') || 1);
let ticketEnCours = null;
let libelles = {};

// --- Connexion de l'agent ---

function afficherConnexion(message = '') {
  agent = null;
  $('#ecran-poste').classList.add('cachee');
  $('#btn-deconnexion').classList.add('cachee');
  $('#ecran-connexion').classList.remove('cachee');
  $('#connexion-message').textContent = message;
  $('#matricule').value = params.get('matricule') || localStorage.getItem('matricule') || '';
  $('#code').value = '';
  $($('#matricule').value ? '#code' : '#matricule').focus();
}

async function ouvrirPoste(agentConnecte) {
  agent = agentConnecte;
  localStorage.setItem('matricule', agent.matricule);
  await initConfig();
  $('#message').textContent = '';
  $('#ecran-connexion').classList.add('cachee');
  $('#ecran-poste').classList.remove('cachee');
  $('#btn-deconnexion').classList.remove('cachee');
  await rafraichir();
}

async function seConnecter(e) {
  e.preventDefault();
  const btn = $('#btn-connexion');
  btn.disabled = true;
  $('#connexion-message').textContent = '';
  try {
    const rep = await API.post('/api/poste/connexion', { matricule: $('#matricule').value, code: $('#code').value });
    await ouvrirPoste(rep.agent);
  } catch (err) {
    $('#connexion-message').textContent = err.message;
    $('#code').select();
  } finally {
    btn.disabled = false;
  }
}

async function seDeconnecter() {
  try {
    await API.post('/api/poste/deconnexion');
    afficherConnexion();
  } catch (e) {
    afficherErreur(e);
  }
}

/** Erreur d'une action : session expirée → écran de connexion, sinon message. */
function afficherErreur(e) {
  if (e.statut === 401) {
    if (agent) afficherConnexion('Session terminée : reconnectez-vous.');
    return;
  }
  $('#message').textContent = 'Erreur : ' + e.message;
  $('#message').className = 'message alerte';
}

async function initConfig() {
  const [guichets, services] = await Promise.all([API.get('/api/guichets'), API.get('/api/services')]);
  libelles = Object.fromEntries(services.map((s) => [s.code, s.libelle]));

  const selG = $('#sel-guichet');
  selG.innerHTML = guichets.map((g) => `<option value="${g.numero}">Guichet ${g.numero}</option>`).join('');
  selG.value = String(guichet);
  selG.onchange = () => {
    guichet = Number(selG.value);
    localStorage.setItem('guichet', String(guichet));
    majTitre(); rafraichir();
  };
  majTitre();
}

function majTitre() {
  $('#titre-guichet').textContent = 'Guichet ' + guichet;
  $('#nom-agent').textContent = [agent.nom, agent.services.join(', ')].filter(Boolean).join(' · ');
}

async function rafraichir() {
  if (!agent) return;
  try {
    const [file, enCours] = await Promise.all([
      API.get('/api/file'),
      API.get('/api/en-cours?guichet=' + guichet),
    ]);
    afficherFile(file);
    afficherEnCours(enCours);
  } catch (e) {
    afficherErreur(e);
  }
}

function afficherFile(file) {
  const ul = $('#file');
  ul.innerHTML = '';
  $('#file-vide').classList.toggle('cachee', file.length > 0);
  $('#file-compte').textContent = file.length;
  for (const t of file) {
    const li = document.createElement('li');
    li.innerHTML =
      `<span class="pastille"><svg class="ico"><use href="/shared/icones.svg#${iconeService(t.codeService)}"/></svg></span>` +
      `<span class="num">${String(t.numero).padStart(3, '0')}</span>` +
      `<span class="svc">${libelles[t.codeService] || t.codeService}</span>` +
      `<span class="heure"><svg class="ico ico-s"><use href="/shared/icones.svg#i-horloge"/></svg>${heureCourte(t.heurePrise)}</span>`;
    ul.appendChild(li);
  }
}

function afficherEnCours(t) {
  ticketEnCours = t;
  const div = $('#en-cours');
  const btn = $('#btn-cloturer');
  const btnDebuter = $('#btn-debuter');
  const enTraitement = Boolean(t) && t.statut === 'en_traitement';
  btnDebuter.disabled = !t || enTraitement;
  $('#btn-debuter-texte').textContent = enTraitement ? 'En traitement' : 'Client présent';
  if (t) {
    div.querySelector('.en-cours-num').textContent = String(t.numero).padStart(3, '0');
    div.querySelector('.en-cours-svc').textContent = libelles[t.codeService] || t.codeService;
    div.classList.remove('vide');
    btn.disabled = false;
  } else {
    div.querySelector('.en-cours-num').textContent = '—';
    div.querySelector('.en-cours-svc').textContent = 'Aucun ticket en cours';
    div.classList.add('vide');
    btn.disabled = true;
  }
}

async function appelerSuivant() {
  $('#message').textContent = '';
  try {
    const rep = await API.post('/api/appeler', { guichet });
    if (!rep.ticket) {
      // Fragment « alt » de la séquence n°1 (T4/T5).
      $('#message').textContent = rep.message || 'Aucun ticket en attente';
      $('#message').className = 'message alerte';
    } else {
      $('#message').textContent = `Ticket ${String(rep.ticket.numero).padStart(3, '0')} appelé.`;
      $('#message').className = 'message';
    }
    await rafraichir();
  } catch (e) {
    afficherErreur(e);
  }
}

async function debuter() {
  if (!ticketEnCours) return;
  const { numero } = ticketEnCours;
  try {
    await API.post('/api/debuter', { num: numero });
    $('#message').textContent = `Ticket ${String(numero).padStart(3, '0')} en traitement.`;
    $('#message').className = 'message';
    await rafraichir();
  } catch (e) {
    afficherErreur(e);
  }
}

async function cloturer() {
  if (!ticketEnCours) return;
  try {
    await API.post('/api/cloturer', { num: ticketEnCours.numero });
    $('#message').textContent = `Ticket ${String(ticketEnCours.numero).padStart(3, '0')} clôturé.`;
    $('#message').className = 'message';
    await rafraichir();
  } catch (e) {
    afficherErreur(e);
  }
}

/** Heure 'HH:MM' à partir d'un ISO (miroir de util/temps côté serveur). */
function heureCourte(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

$('#form-connexion').onsubmit = seConnecter;
$('#btn-deconnexion').onclick = seDeconnecter;
$('#btn-appeler').onclick = appelerSuivant;
$('#btn-debuter').onclick = debuter;
$('#btn-cloturer').onclick = cloturer;

// Temps réel : toute évolution de la file rafraîchit l'écran (push),
// avec repli en polling 2 s si le WebSocket tombe.
const badge = $('#badge');
connecterTempsReel(
  (ev) => { if (ev.type === 'marque') Marque.charger(); else rafraichir(); },
  (etat) => {
    badge.className = 'badge-connexion ' + (etat === 'ok' ? 'ok' : 'ko');
    badge.textContent = etat === 'ok' ? 'Temps réel' : 'Reconnexion…';
  },
  () => rafraichir()
);

API.get('/api/poste/session')
  .then((s) => (s.agent ? ouvrirPoste(s.agent) : afficherConnexion()))
  .catch((e) => afficherConnexion('Erreur : ' + e.message));
