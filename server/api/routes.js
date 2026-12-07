'use strict';

const express = require('express');
const { NB_APPELS_RECENTS, DELAI_ABANDON_MIN } = require('../config');

/**
 * Routes de l'API HTTP/JSON.
 *
 * Contrat inter-couches (Partie 6.2) : ces contrôleurs sont MINCES. Ils ne
 * font que traduire HTTP ⇄ appels de la couche métier (GestionnaireFile /
 * Statistiques). Aucune requête SQL, aucune règle de gestion ici.
 *
 * @param {object} ctx  contexte assemblé (voir contexte.js)
 * @param {object} auth authentification administrateur et agent (voir auth.js)
 */
function creerRoutes(ctx, auth) {
  const { gestionnaire, statistiques, dao, marque, codes } = ctx;
  const r = express.Router();

  // Connexions, puis garde : tout ce qui n'est pas explicitement public
  // (borne, mural) exige une session agent ou administrateur.
  r.use('/admin', auth.routesAdmin);
  r.use('/poste', auth.routesPoste);
  r.use(auth.protegerApi);

  // Enveloppe async : erreurs métier → 400, autres → 500.
  const geree = (fn) => async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (e && e.metier) return res.status(400).json({ erreur: e.message });
      console.error(e);
      res.status(500).json({ erreur: 'Erreur interne' });
    }
  };

  // --- Référentiel (borne) ---
  r.get('/services', geree(async (req, res) => {
    const services = await gestionnaire.servicesDisponibles();
    res.json(services.map((s) => s.versJSON()));
  }));

  r.get('/agents', geree(async (req, res) => {
    const [agents, avecCode] = await Promise.all([dao.agentDAO.tous(), codes.agentsAvecCode()]);
    res.json(agents.map((a) => ({ ...a.versJSON(), codeDefini: avecCode.has(a.matricule) })));
  }));

  r.get('/guichets', geree(async (req, res) => {
    const guichets = await dao.guichetDAO.tous();
    res.json(guichets.map((g) => g.versJSON()));
  }));

  // --- Admin CRUD : Services ---
  r.post('/services', geree(async (req, res) => {
    const { code, libelle, dureeCible } = req.body || {};
    if (!code || !libelle) return res.status(400).json({ erreur: 'code et libelle requis' });
    await dao.serviceDAO.creer(code, libelle, dureeCible || 5);
    res.status(201).json({ ok: true });
  }));

  r.put('/services/:code', geree(async (req, res) => {
    const { libelle, dureeCible } = req.body || {};
    await dao.serviceDAO.modifier(req.params.code, libelle, dureeCible);
    res.json({ ok: true });
  }));

  r.delete('/services/:code', geree(async (req, res) => {
    try {
      await dao.serviceDAO.supprimer(req.params.code);
      res.json({ ok: true });
    } catch (e) {
      if (e.message.includes('FOREIGN KEY') || e.code === 'SQLITE_CONSTRAINT_FOREIGNKEY' || e.errno === 1451) {
        return res.status(400).json({ erreur: 'Impossible de supprimer ce service car des données (tickets/stats) y sont liées.' });
      }
      throw e;
    }
  }));

  // --- Admin CRUD : Agents ---
  r.post('/agents', geree(async (req, res) => {
    const { matricule, nom, code } = req.body || {};
    if (!matricule || !nom) return res.status(400).json({ erreur: 'matricule et nom requis' });
    if (code) codes.valider(code); // avant toute écriture
    await dao.agentDAO.creer(matricule, nom);
    if (code) await codes.definir(matricule, code);
    res.status(201).json({ ok: true });
  }));

  r.put('/agents/:matricule', geree(async (req, res) => {
    const { nom, code } = req.body || {};
    if (code) codes.valider(code); // avant toute écriture
    await dao.agentDAO.modifier(req.params.matricule, nom);
    if (code) {
      await codes.definir(req.params.matricule, code);
      auth.revoquerAgent(req.params.matricule);
    }
    res.json({ ok: true });
  }));

  r.delete('/agents/:matricule', geree(async (req, res) => {
    try {
      await dao.agentDAO.supprimer(req.params.matricule);
      auth.revoquerAgent(req.params.matricule);
      res.json({ ok: true });
    } catch (e) {
      if (e.message.includes('FOREIGN KEY') || e.code === 'SQLITE_CONSTRAINT_FOREIGNKEY' || e.errno === 1451) {
        return res.status(400).json({ erreur: 'Impossible de supprimer cet agent car des données y sont liées.' });
      }
      throw e;
    }
  }));

  // --- Admin CRUD : Guichets ---
  r.post('/guichets', geree(async (req, res) => {
    const { numero, etat } = req.body || {};
    if (!numero) return res.status(400).json({ erreur: 'numero requis' });
    await dao.guichetDAO.creer(numero, etat || 'ouvert');
    res.status(201).json({ ok: true });
  }));

  r.put('/guichets/:numero', geree(async (req, res) => {
    const { etat } = req.body || {};
    await dao.guichetDAO.modifier(req.params.numero, etat);
    res.json({ ok: true });
  }));

  r.delete('/guichets/:numero', geree(async (req, res) => {
    try {
      await dao.guichetDAO.supprimer(req.params.numero);
      res.json({ ok: true });
    } catch (e) {
      if (e.message.includes('FOREIGN KEY') || e.code === 'SQLITE_CONSTRAINT_FOREIGNKEY' || e.errno === 1451) {
        return res.status(400).json({ erreur: 'Impossible de supprimer ce guichet car des tickets y sont liés.' });
      }
      throw e;
    }
  }));

  // --- Admin : Habilitations (agent ↔ service, RG3) ---
  r.get('/habilitations', geree(async (req, res) => {
    const paires = await dao.habilitationDAO.toutes();
    res.json(paires.map((h) => ({ matricule: h.matricule, codeService: h.code_service })));
  }));

  r.post('/habilitations', geree(async (req, res) => {
    const { matricule, codeService } = req.body || {};
    if (!matricule || !codeService) {
      return res.status(400).json({ erreur: 'matricule et codeService requis' });
    }
    try {
      await dao.habilitationDAO.ajouter(matricule, codeService);
      res.status(201).json({ ok: true });
    } catch (e) {
      if (e.message.includes('FOREIGN KEY') || e.code === 'SQLITE_CONSTRAINT_FOREIGNKEY' || e.errno === 1452) {
        return res.status(400).json({ erreur: 'Agent ou service inexistant.' });
      }
      throw e;
    }
  }));

  r.delete('/habilitations/:matricule/:codeService', geree(async (req, res) => {
    await dao.habilitationDAO.retirer(req.params.matricule, req.params.codeService);
    res.json({ ok: true });
  }));

  // --- BORNE : prendre un ticket (opération 6.1 prendreTicket) ---
  r.post('/tickets', geree(async (req, res) => {
    const { codeService } = req.body || {};
    if (!codeService) return res.status(400).json({ erreur: 'codeService requis' });
    const ticket = await gestionnaire.prendreTicket(codeService);
    res.status(201).json(ticket.versJSON());
  }));

  // --- POSTE AGENT : sa file d'attente ---
  r.get('/file', geree(async (req, res) => {
    const file = await gestionnaire.fileDeAgent(req.matricule); // agent connecté
    res.json(file.map((t) => t.versJSON()));
  }));

  // --- POSTE AGENT : son ticket en cours ---
  r.get('/en-cours', geree(async (req, res) => {
    const t = await gestionnaire.enCours(req.matricule);
    res.json(t ? t.versJSON() : null);
  }));

  // --- POSTE AGENT : appeler le suivant (opération 6.1 appelerSuivant) ---
  r.post('/appeler', geree(async (req, res) => {
    const { guichet } = req.body || {};
    if (!guichet) return res.status(400).json({ erreur: 'guichet requis' });
    const ticket = await gestionnaire.appelerSuivant(req.matricule, Number(guichet));
    // Fragment « alt » de la séquence n°1 : aucun ticket → message « aucun ».
    if (!ticket) return res.json({ ticket: null, message: 'Aucun ticket en attente' });
    res.json({ ticket: ticket.versJSON() });
  }));

  // --- POSTE AGENT : client présent, début du traitement (transition débuter()) ---
  r.post('/debuter', geree(async (req, res) => {
    const { num } = req.body || {};
    if (num === undefined) return res.status(400).json({ erreur: 'num requis' });
    const ticket = await gestionnaire.debuterTraitement(Number(num), req.matricule);
    res.json({ ticket: ticket.versJSON() });
  }));

  // --- POSTE AGENT : clôturer (opération 6.1 cloturerTicket) ---
  r.post('/cloturer', geree(async (req, res) => {
    const { num, date } = req.body || {};
    if (num === undefined) return res.status(400).json({ erreur: 'num requis' });
    await gestionnaire.cloturerTicket(Number(num), date ? new Date(date) : undefined, req.matricule);
    res.json({ ok: true });
  }));

  // --- ÉCRAN MURAL : état courant (repli polling si WebSocket indisponible) ---
  r.get('/mural', geree(async (req, res) => {
    const etat = await gestionnaire.etatMural(NB_APPELS_RECENTS);
    res.json({
      courant: etat.courant ? etat.courant.versJSON() : null,
      recents: etat.recents.map((t) => t.versJSON()),
    });
  }));

  // --- Admin : tickets restés ouverts (agent parti sans clôturer) ---
  r.get('/tickets/ouverts', geree(async (req, res) => {
    const ouverts = await gestionnaire.ticketsOuverts();
    res.json(ouverts.map((o) => ({ ...o.ticket.versJSON(), nomAgent: o.nomAgent })));
  }));

  r.post('/tickets/:date/:num/cloturer', geree(async (req, res) => {
    const { date, num } = req.params;
    await gestionnaire.cloturerTicketOuvert(Number(num), date);
    await statistiques.calculerRapport(date); // met à jour le rapport archivé
    res.json({ ok: true });
  }));

  // --- Traitements automatiques (exposés pour supervision / démonstration) ---
  r.post('/abandons', geree(async (req, res) => {
    const delai = Number((req.body && req.body.delaiMin) || DELAI_ABANDON_MIN);
    const nb = await gestionnaire.marquerAbandons(delai);
    res.json({ nb });
  }));

  r.get('/stats', geree(async (req, res) => {
    const { date } = req.query;
    res.json(await statistiques.calculerRapport(date));
  }));

  // --- Personnalisation client (marque, couleurs, messages publicitaires) ---
  r.get('/marque', geree(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(marque.lire());
  }));

  r.put('/marque', geree(async (req, res) => {
    res.json(marque.enregistrer(req.body));
  }));

  r.delete('/marque', geree(async (req, res) => {
    res.json(marque.reinitialiser());
  }));

  // Envoi d'un média (corps brut, type MIME dans Content-Type) → { url, type }.
  r.post(
    '/medias',
    express.raw({ type: ['image/*', 'video/*'], limit: '50mb' }),
    geree(async (req, res) => {
      res.status(201).json(marque.ajouterMedia(req.body, req.get('Content-Type')));
    })
  );

  r.get('/marque/modeles', geree(async (req, res) => {
    res.json(marque.modeles());
  }));

  r.get('/marque/modeles/:id', geree(async (req, res) => {
    res.json(marque.modele(req.params.id));
  }));

  // Corps refusé par le parseur (fichier trop lourd, JSON invalide) → message clair.
  r.use((err, req, res, next) => {
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({ erreur: 'Fichier trop lourd (50 Mo maximum)' });
    }
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ erreur: 'Requête invalide' });
    }
    next(err);
  });

  return r;
}

module.exports = { creerRoutes };
