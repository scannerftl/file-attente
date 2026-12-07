'use strict';

const crypto = require('crypto');
const express = require('express');
const { creerSessions, creerLimiteur } = require('./sessions');

const LONGUEUR_MIN = 8;
const HEURE_MS = 60 * 60 * 1000;
const TROP_D_ESSAIS = 'Trop de tentatives. Réessayez dans une minute.';

/**
 * Accès à l'API, du plus ouvert au plus fermé :
 *   - routes publiques : borne et écran mural ;
 *   - routes agent : session ouverte avec le matricule et le code de l'agent ;
 *   - tout le reste, y compris une route ajoutée plus tard : administrateur.
 */
const ROUTES_PUBLIQUES = new Set(['GET /services', 'GET /marque', 'GET /mural', 'POST /tickets']);
const ROUTES_AGENT = new Set([
  'GET /file', 'GET /en-cours', 'POST /appeler', 'POST /debuter', 'POST /cloturer',
]);
const ROUTES_AGENT_OU_ADMIN = new Set(['GET /guichets']);

const empreinte = (v) => crypto.createHash('sha256').update(String(v)).digest();

/**
 * Authentification de l'administration (mot de passe unique ADMIN_PASSWORD ;
 * sans lui elle reste verrouillée) et du poste agent (code personnel).
 *
 * @param {object} ctx  contexte assemblé (voir contexte.js)
 * @param {object} [opts]
 * @param {string} [opts.motDePasse]       mot de passe de l'administration
 * @param {() => number} [opts.maintenant] horloge en ms (tests)
 */
function creerAuth(ctx, { motDePasse = '', maintenant = Date.now } = {}) {
  const configure = motDePasse.length >= LONGUEUR_MIN;
  const attendu = empreinte(motDePasse);
  const limiteur = creerLimiteur(maintenant);
  const admins = creerSessions({ cookie: 'admin_session', dureeMs: 8 * HEURE_MS, maintenant });
  const agents = creerSessions({ cookie: 'agent_session', dureeMs: 12 * HEURE_MS, maintenant });

  const asynchrone = (fn) => (req, res, next) => fn(req, res).catch(next);

  // --- Administration ---
  const routesAdmin = express.Router();

  routesAdmin.get('/session', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ configure, connecte: Boolean(admins.lire(req)) });
  });

  routesAdmin.post('/connexion', (req, res) => {
    if (!configure) {
      return res.status(503).json({
        erreur: `Administration verrouillée : définissez ADMIN_PASSWORD (${LONGUEUR_MIN} caractères minimum) sur le serveur.`,
      });
    }
    const cle = `admin|${req.ip}`;
    if (!limiteur.autoriser(cle)) return res.status(429).json({ erreur: TROP_D_ESSAIS });
    const saisi = (req.body && req.body.motDePasse) || '';
    if (!crypto.timingSafeEqual(empreinte(saisi), attendu)) {
      return res.status(401).json({ erreur: 'Mot de passe incorrect' });
    }
    limiteur.reussite(cle);
    admins.ouvrir(req, res, { admin: true });
    res.json({ ok: true });
  });

  routesAdmin.post('/deconnexion', (req, res) => {
    admins.fermer(req, res);
    res.json({ ok: true });
  });

  // --- Poste agent ---
  const routesPoste = express.Router();

  const profil = async (matricule) => {
    const agent = await ctx.dao.agentDAO.trouver(matricule);
    if (!agent) return null;
    agent.services = await ctx.habilitation.servicesDe(agent.matricule);
    return agent.versJSON();
  };

  routesPoste.get('/session', asynchrone(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const session = agents.lire(req);
    res.json({ agent: session ? await profil(session.matricule) : null });
  }));

  routesPoste.post('/connexion', asynchrone(async (req, res) => {
    const { matricule, code } = req.body || {};
    if (typeof matricule !== 'string' || typeof code !== 'string') {
      return res.status(400).json({ erreur: 'matricule et code requis' });
    }
    // Clé bâtie sur le matricule de la base : MySQL ignore la casse et les
    // accents, des variantes d'écriture contourneraient sinon la limite.
    const agent = await ctx.dao.agentDAO.trouver(matricule.trim());
    const cle = `agent|${req.ip}|${agent ? agent.matricule : ''}`;
    if (!limiteur.autoriser(cle)) return res.status(429).json({ erreur: TROP_D_ESSAIS });
    if (!(await ctx.codes.verifier(agent && agent.matricule, code))) {
      return res.status(401).json({ erreur: 'Matricule ou code incorrect' });
    }
    limiteur.reussite(cle);
    agents.ouvrir(req, res, { matricule: agent.matricule });
    res.json({ agent: await profil(agent.matricule) });
  }));

  routesPoste.post('/deconnexion', (req, res) => {
    agents.fermer(req, res);
    res.json({ ok: true });
  });

  /** À appeler quand le code d'un agent change ou que l'agent est supprimé. */
  const revoquerAgent = (matricule) => {
    const cible = String(matricule).toLowerCase();
    agents.revoquer((s) => s.matricule.toLowerCase() === cible);
  };

  /** Garde de l'API. Sur les routes agent, req.matricule vient de la session. */
  const protegerApi = (req, res, next) => {
    const route = `${req.method} ${req.path}`;
    if (ROUTES_PUBLIQUES.has(route)) return next();

    const agent = agents.lire(req);
    if (ROUTES_AGENT.has(route)) {
      if (!agent) return res.status(401).json({ erreur: 'Connexion agent requise' });
      req.matricule = agent.matricule;
      return next();
    }
    if (admins.lire(req) || (agent && ROUTES_AGENT_OU_ADMIN.has(route))) return next();
    res.status(401).json({ erreur: 'Connexion administrateur requise' });
  };

  /** Garde de la page /admin/ : renvoie vers l'écran de connexion. */
  const protegerPage = (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (admins.lire(req)) return next();
    res.redirect('/admin/connexion.html');
  };

  return { configure, routesAdmin, routesPoste, revoquerAgent, protegerApi, protegerPage };
}

module.exports = { creerAuth };
