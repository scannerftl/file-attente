'use strict';

const crypto = require('crypto');
const express = require('express');

const COOKIE = 'admin_session';
const LONGUEUR_MIN = 8;
const DUREE_SESSION_MS = 8 * 60 * 60 * 1000; // une journée de travail
const MAX_ECHECS = 5;
const BLOCAGE_MS = 60 * 1000;

/**
 * Seules ces routes de l'API sont ouvertes sans connexion : elles servent à la
 * borne, au poste agent et à l'écran mural. Toute autre route, y compris une
 * route ajoutée plus tard, exige une session administrateur.
 */
const ROUTES_PUBLIQUES = new Set([
  'GET /services', 'GET /agents', 'GET /guichets', 'GET /marque',
  'GET /file', 'GET /en-cours', 'GET /mural',
  'POST /tickets', 'POST /appeler', 'POST /debuter', 'POST /cloturer',
]);

const empreinte = (v) => crypto.createHash('sha256').update(String(v)).digest();

function lireJeton(req) {
  for (const morceau of (req.headers.cookie || '').split(';')) {
    const [nom, valeur] = morceau.trim().split('=');
    if (nom === COOKIE) return valeur;
  }
  return null;
}

/**
 * Authentification de l'administration : un mot de passe unique (variable
 * ADMIN_PASSWORD) et des sessions en mémoire, perdues au redémarrage.
 * Sans mot de passe valide configuré, l'administration reste verrouillée.
 *
 * @param {object} opts
 * @param {string} [opts.motDePasse]
 * @param {() => number} [opts.maintenant] horloge en ms (tests)
 */
function creerAuthAdmin({ motDePasse = '', maintenant = Date.now } = {}) {
  const configure = motDePasse.length >= LONGUEUR_MIN;
  const attendu = empreinte(motDePasse);
  const sessions = new Map(); // jeton → expiration (ms)
  const echecs = new Map(); // adresse IP → { nb, fin }

  const purger = () => {
    for (const [jeton, fin] of sessions) if (fin <= maintenant()) sessions.delete(jeton);
    for (const [ip, e] of echecs) if (e.fin <= maintenant()) echecs.delete(ip);
  };

  const estConnecte = (req) => (sessions.get(lireJeton(req)) || 0) > maintenant();

  const optionsCookie = (req) => ({ httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/' });

  const routes = express.Router();

  routes.get('/session', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ configure, connecte: estConnecte(req) });
  });

  routes.post('/connexion', (req, res) => {
    if (!configure) {
      return res.status(503).json({
        erreur: `Administration verrouillée : définissez ADMIN_PASSWORD (${LONGUEUR_MIN} caractères minimum) sur le serveur.`,
      });
    }
    purger();
    const echec = echecs.get(req.ip) || { nb: 0, fin: 0 };
    if (echec.nb >= MAX_ECHECS) {
      return res.status(429).json({ erreur: 'Trop de tentatives. Réessayez dans une minute.' });
    }
    const saisi = (req.body && req.body.motDePasse) || '';
    if (!crypto.timingSafeEqual(empreinte(saisi), attendu)) {
      echecs.set(req.ip, { nb: echec.nb + 1, fin: maintenant() + BLOCAGE_MS });
      return res.status(401).json({ erreur: 'Mot de passe incorrect' });
    }
    echecs.delete(req.ip);
    const jeton = crypto.randomBytes(32).toString('hex');
    sessions.set(jeton, maintenant() + DUREE_SESSION_MS);
    res.cookie(COOKIE, jeton, { ...optionsCookie(req), maxAge: DUREE_SESSION_MS });
    res.json({ ok: true });
  });

  routes.post('/deconnexion', (req, res) => {
    sessions.delete(lireJeton(req));
    res.clearCookie(COOKIE, optionsCookie(req));
    res.json({ ok: true });
  });

  /** Garde de l'API : laisse passer les routes publiques, exige une session sinon. */
  const protegerApi = (req, res, next) => {
    if (ROUTES_PUBLIQUES.has(`${req.method} ${req.path}`) || estConnecte(req)) return next();
    res.status(401).json({ erreur: 'Connexion administrateur requise' });
  };

  /** Garde de la page /admin/ : renvoie vers l'écran de connexion. */
  const protegerPage = (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (estConnecte(req)) return next();
    res.redirect('/admin/connexion.html');
  };

  return { configure, routes, protegerApi, protegerPage };
}

module.exports = { creerAuthAdmin };
