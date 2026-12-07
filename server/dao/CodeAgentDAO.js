'use strict';

/** CodeAgentDAO — empreintes des codes de connexion au poste agent. */
class CodeAgentDAO {
  constructor(cnx) {
    this.cnx = cnx;
  }

  async trouver(matricule) {
    const l = await this.cnx.get('SELECT empreinte FROM CodeAgent WHERE matricule = ?', [matricule]);
    return l ? l.empreinte : null;
  }

  /** Matricules des agents qui ont un code. */
  async matricules() {
    const rows = await this.cnx.all('SELECT matricule FROM CodeAgent', []);
    return rows.map((l) => l.matricule);
  }

  /** Crée ou remplace le code (REPLACE : commun à SQLite et MySQL). */
  async enregistrer(matricule, empreinte) {
    await this.cnx.run('REPLACE INTO CodeAgent (matricule, empreinte) VALUES (?, ?)', [matricule, empreinte]);
  }
}

module.exports = CodeAgentDAO;
