'use strict';

const crypto = require('crypto');
const { promisify } = require('util');
const { ErreurMetier } = require('./GestionnaireFile');

const scrypt = promisify(crypto.scrypt);
const LONGUEUR_MIN = 6;
const LONGUEUR_MAX = 64;

/**
 * GestionCodeAgent (couche métier) — code personnel de connexion au poste.
 * Seule une empreinte salée (scrypt) est conservée, au format « sel:hachage ».
 */
class GestionCodeAgent {
  constructor(codeAgentDAO) {
    this.codeAgentDAO = codeAgentDAO;
  }

  /** Lève une ErreurMetier si le code n'est pas acceptable. */
  valider(code) {
    if (typeof code !== 'string' || code.length < LONGUEUR_MIN || code.length > LONGUEUR_MAX) {
      throw new ErreurMetier(`Le code doit contenir entre ${LONGUEUR_MIN} et ${LONGUEUR_MAX} caractères`);
    }
  }

  async definir(matricule, code) {
    this.valider(code);
    const sel = crypto.randomBytes(16).toString('hex');
    const hachage = await scrypt(code, sel, 32);
    await this.codeAgentDAO.enregistrer(matricule, `${sel}:${hachage.toString('hex')}`);
  }

  /** Faux si l'agent est inconnu (matricule nul), sans code, ou si le code diffère. */
  async verifier(matricule, code) {
    const empreinte = matricule ? await this.codeAgentDAO.trouver(matricule) : null;
    // Même calcul sans empreinte : la durée ne révèle pas si l'agent existe.
    const [sel, attendu] = (empreinte || `x:${'0'.repeat(64)}`).split(':');
    const saisi = await scrypt(code.slice(0, LONGUEUR_MAX + 1), sel, 32);
    return crypto.timingSafeEqual(saisi, Buffer.from(attendu, 'hex')) && Boolean(empreinte);
  }

  /** Ensemble des matricules ayant un code. */
  async agentsAvecCode() {
    return new Set(await this.codeAgentDAO.matricules());
  }
}

module.exports = GestionCodeAgent;
