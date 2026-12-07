'use strict';

const crypto = require('crypto');

const MAX_ECHECS = 5;
const BLOCAGE_MS = 60 * 1000;

/**
 * Sessions en mémoire (perdues au redémarrage), identifiées par un jeton
 * aléatoire dans un cookie HttpOnly.
 *
 * @param {object} opts
 * @param {string} opts.cookie   nom du cookie
 * @param {number} opts.dureeMs  durée de validité
 * @param {() => number} opts.maintenant horloge en ms
 */
function creerSessions({ cookie, dureeMs, maintenant }) {
  const sessions = new Map(); // jeton → { donnees, fin }

  const lireJeton = (req) => {
    for (const morceau of (req.headers.cookie || '').split(';')) {
      const [nom, valeur] = morceau.trim().split('=');
      if (nom === cookie) return valeur;
    }
    return null;
  };
  const optionsCookie = (req) => ({ httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/' });

  return {
    /** Données de la session en cours, ou null. */
    lire(req) {
      const s = sessions.get(lireJeton(req));
      return s && s.fin > maintenant() ? s.donnees : null;
    },
    ouvrir(req, res, donnees) {
      for (const [jeton, s] of sessions) if (s.fin <= maintenant()) sessions.delete(jeton);
      sessions.delete(lireJeton(req)); // remplace la session précédente de ce navigateur
      const jeton = crypto.randomBytes(32).toString('hex');
      sessions.set(jeton, { donnees, fin: maintenant() + dureeMs });
      res.cookie(cookie, jeton, { ...optionsCookie(req), maxAge: dureeMs });
    },
    fermer(req, res) {
      sessions.delete(lireJeton(req));
      res.clearCookie(cookie, optionsCookie(req));
    },
    /** Ferme toutes les sessions dont les données vérifient la condition. */
    revoquer(condition) {
      for (const [jeton, s] of sessions) if (condition(s.donnees)) sessions.delete(jeton);
    },
  };
}

/** Limite les essais : 5 échecs pour une même clé bloquent une minute. */
function creerLimiteur(maintenant) {
  const essais = new Map(); // clé → { nb, fin }
  return {
    /** Compte un essai ; renvoie false si la clé est bloquée. */
    autoriser(cle) {
      for (const [c, e] of essais) if (e.fin <= maintenant()) essais.delete(c);
      const { nb } = essais.get(cle) || { nb: 0 };
      if (nb >= MAX_ECHECS) return false;
      // Compté avant la vérification : des essais parallèles ne passent pas la limite.
      essais.set(cle, { nb: nb + 1, fin: maintenant() + BLOCAGE_MS });
      return true;
    },
    reussite(cle) {
      essais.delete(cle);
    },
  };
}

module.exports = { creerSessions, creerLimiteur };
