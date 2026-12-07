'use strict';

const Ticket = require('./models/Ticket');
const TicketDAO = require('../dao/TicketDAO');
const { PlusAncienDabord } = require('./StrategiePriorite');
const { horlogeSysteme } = require('../util/horloge');
const { versISO, dateDuJour, minutesEntre } = require('../util/temps');

/** Garde-fou : nombre d'essais pour attribuer un numéro lors de prises simultanées. */
const MAX_ESSAIS_NUMERO = 100;

/**
 * GestionnaireFile — objet central de la couche métier (classe 3.1).
 *
 * Porte les opérations publiques de la Partie 6.1. C'est le SEUL composant
 * que les IHM appellent (contrat inter-couches, Partie 6.2). Il orchestre les
 * DAO, l'habilitation, la stratégie de priorité et la notification des écrans ;
 * il ne contient aucune requête SQL.
 *
 * Toutes les opérations sont asynchrones : elles dépendent des DAO, eux-mêmes
 * bâtis sur l'interface Connexion (SQLite ou MySQL, indifféremment).
 */
class GestionnaireFile {
  /**
   * @param {object} deps
   * @param {import('../dao/TicketDAO')}   deps.ticketDAO
   * @param {import('../dao/ServiceDAO')}  deps.serviceDAO
   * @param {import('../dao/GuichetDAO')}  deps.guichetDAO
   * @param {import('./GestionHabilitation')} deps.habilitation
   * @param {import('./ServiceNotification')} deps.notification
   * @param {object} [deps.horloge]   horloge injectable (tests)
   * @param {object} [deps.strategie] stratégie de priorité (patron Stratégie)
   */
  constructor({ ticketDAO, serviceDAO, guichetDAO, habilitation, notification, horloge, strategie }) {
    this.ticketDAO = ticketDAO;
    this.serviceDAO = serviceDAO;
    this.guichetDAO = guichetDAO;
    this.habilitation = habilitation;
    this.notification = notification;
    this.horloge = horloge || horlogeSysteme;
    this.strategie = strategie || new PlusAncienDabord();
  }

  // =====================================================================
  //  OPÉRATIONS PUBLIQUES — Partie 6.1
  // =====================================================================

  /**
   * prendreTicket(codeService) → Ticket
   * RG5 : n° = max du jour + 1 ; statut « attente » ; horodatage.
   * (Séquence n°2 : c'est le GestionnaireFile qui attribue le numéro.)
   */
  async prendreTicket(codeService) {
    if (!(await this.serviceDAO.existe(codeService))) {
      throw new ErreurMetier(`Service inconnu : ${codeService}`);
    }
    const maintenant = this.horloge.maintenant();
    const date = dateDuJour(maintenant);

    const ticket = new Ticket({
      date,
      codeService,
      statut: Ticket.ETATS.ATTENTE,
      heurePrise: versISO(maintenant),
    });
    // Prises simultanées : si une autre borne vient de prendre ce numéro (refus
    // de la contrainte d'unicité), on recommence avec le suivant.
    for (let essai = 1; ; essai++) {
      ticket.numero = (await this.ticketDAO.maxNumeroDuJour(date)) + 1; // RG5
      try {
        await this.ticketDAO.insererTicket(ticket);
        break;
      } catch (e) {
        if (!TicketDAO.estNumeroDejaPris(e) || essai >= MAX_ESSAIS_NUMERO) throw e;
      }
    }

    // La file a changé : prévenir les postes agent.
    this.notification.notifier({ type: 'ticket', ticket: ticket.versJSON() });
    return ticket;
  }

  /**
   * appelerSuivant(matricule, guichet) → Ticket | null
   * RG2 (le plus ancien) parmi RG3 (services habilités) ; statut « appelé » ;
   * horodatage ; notifie les écrans (Observateur).
   * Renvoie null si l'agent n'a aucun ticket appelable (message « aucun »).
   *
   * NB : le paramètre `guichet` provient du contexte du poste (le poste est
   * rattaché à un guichet) ; il est nécessaire pour notifier « ticket → guichet ».
   */
  async appelerSuivant(matricule, guichet) {
    const services = await this.habilitation.servicesDe(matricule); // RG3
    if (services.length === 0) return null;

    // Un ticket en traitement n'est jamais abandonné automatiquement : il doit
    // être clôturé avant l'appel suivant, sinon il resterait ouvert.
    const enCours = await this.enCours(matricule);
    if (enCours && enCours.statut === Ticket.ETATS.EN_TRAITEMENT) {
      throw new ErreurMetier(`Clôturez d'abord le ticket ${enCours.numero} en traitement`);
    }

    const maintenant = this.horloge.maintenant();
    const date = dateDuJour(maintenant);

    const heureAppel = versISO(maintenant);

    // Réservation atomique : le ticket n'est pris que s'il est encore en attente.
    // Si un autre guichet vient de l'appeler, on choisit le suivant.
    let ticket;
    let reserve = 0;
    while (reserve === 0) {
      ticket = await this.strategie.choisir(this.ticketDAO, services, date); // RG2
      if (!ticket) return null; // aucun ticket en attente pour ses services

      if (!ticket.peutPasserA(Ticket.ETATS.APPELE)) {
        throw new ErreurMetier(`Transition invalide ${ticket.statut} → appele`);
      }

      reserve = await this.ticketDAO.majStatut(
        ticket.numero, date, { statut: Ticket.ETATS.APPELE, heureAppel, guichet }, Ticket.ETATS.ATTENTE
      );
    }
    await this.ticketDAO.attribuer(ticket.id, matricule);
    ticket.statut = Ticket.ETATS.APPELE;
    ticket.heureAppel = heureAppel;
    ticket.guichet = guichet;

    // Patron Observateur : les écrans muraux sont notifiés sans être connus ici.
    this.notification.notifier({ type: 'appel', ticket: ticket.versJSON(), guichet });
    return ticket;
  }

  /**
   * debuterTraitement(num, matricule) → Ticket
   * Transition « débuter() » du diagramme d'états 3.4 : le client s'est présenté
   * au guichet. Statut « en traitement » : le ticket n'est plus candidat à
   * l'abandon (RG6), quelle que soit la durée du traitement.
   * @param {number} num
   * @param {string} [matricule] si fourni, seul l'agent qui a appelé le ticket est accepté
   */
  async debuterTraitement(num, matricule) {
    const date = dateDuJour(this.horloge.maintenant());

    const ticket = await this.ticketDAO.trouver(num, date);
    if (!ticket) throw new ErreurMetier(`Ticket ${num} introuvable pour le ${date}`);

    await this._verifierAgent(ticket, matricule);

    if (!ticket.peutPasserA(Ticket.ETATS.EN_TRAITEMENT)) {
      throw new ErreurMetier(`Transition invalide ${ticket.statut} → en_traitement`);
    }

    const nb = await this.ticketDAO.majStatut(
      num, date, { statut: Ticket.ETATS.EN_TRAITEMENT }, Ticket.ETATS.APPELE
    );
    if (nb === 0) throw new ErreurMetier(`Le ticket ${num} n'est plus à l'état appelé`);
    ticket.statut = Ticket.ETATS.EN_TRAITEMENT;

    this.notification.notifier({ type: 'traitement', ticket: ticket.versJSON() });
    return ticket;
  }

  /**
   * cloturerTicket(num, dateFin, matricule) → void
   * RG7 : heure_fin > heure_appel. Statut « terminé ».
   * @param {number} num
   * @param {Date}   [dateFin]  instant de clôture (défaut : maintenant)
   * @param {string} [matricule] si fourni, seul l'agent qui a appelé le ticket est accepté
   */
  async cloturerTicket(num, dateFin, matricule) {
    const instant = dateFin ? new Date(dateFin) : this.horloge.maintenant();
    const date = dateDuJour(instant);

    const ticket = await this.ticketDAO.trouver(num, date);
    if (!ticket) throw new ErreurMetier(`Ticket ${num} introuvable pour le ${date}`);

    await this._verifierAgent(ticket, matricule);

    if (!ticket.peutPasserA(Ticket.ETATS.TERMINE)) {
      throw new ErreurMetier(`Transition invalide ${ticket.statut} → termine`);
    }

    const heureFin = versISO(instant);
    // RG7 : la clôture doit être postérieure à l'appel.
    if (minutesEntre(ticket.heureAppel, heureFin) <= 0) {
      throw new ErreurMetier('RG7 : heure_fin doit être postérieure à heure_appel');
    }

    await this.ticketDAO.majStatut(num, date, { statut: Ticket.ETATS.TERMINE, heureFin });
    ticket.statut = Ticket.ETATS.TERMINE;
    ticket.heureFin = heureFin;

    this.notification.notifier({ type: 'cloture', ticket: ticket.versJSON() });
  }

  /**
   * cloturerTicketOuvert(num, date) → void
   * Clôture par le responsable d'un ticket resté « en traitement » (agent parti
   * sans clôturer), y compris un jour passé. La fin réelle étant inconnue,
   * heure_fin reste vide : le ticket est compté dans les statistiques sans
   * fausser le temps de traitement moyen.
   */
  async cloturerTicketOuvert(num, date) {
    const nb = await this.ticketDAO.majStatut(
      num, date, { statut: Ticket.ETATS.TERMINE }, Ticket.ETATS.EN_TRAITEMENT
    );
    if (nb === 0) throw new ErreurMetier(`Le ticket ${num} du ${date} n'est pas en traitement`);

    const ticket = await this.ticketDAO.trouver(num, date);
    this.notification.notifier({ type: 'cloture', ticket: ticket.versJSON() });
  }

  /**
   * marquerAbandons(delaiMin) → nb
   * RG6 : les tickets appelés depuis plus de `delaiMin` minutes sans que le
   * client se soit présenté passent « abandonné ». Traitement automatique (MOT : toutes les 5 min).
   */
  async marquerAbandons(delaiMin) {
    const maintenant = this.horloge.maintenant();
    const date = dateDuJour(maintenant);
    const limiteISO = versISO(new Date(maintenant.getTime() - delaiMin * 60000));

    const candidats = await this.ticketDAO.appelesNonClotures(date, limiteISO);
    let nb = 0;
    for (const t of candidats) {
      // Conditionnel : l'agent a pu débuter ou clôturer le ticket entre-temps.
      nb += await this.ticketDAO.majStatut(
        t.numero, date, { statut: Ticket.ETATS.ABANDONNE }, Ticket.ETATS.APPELE
      );
    }
    if (nb > 0) {
      this.notification.notifier({ type: 'abandons', nb });
    }
    return nb;
  }

  /**
   * tempsAttenteMoyen(codeService, date) → minutes (réel) | null
   * Moyenne(heure_appel − heure_prise) sur les tickets terminés du service.
   * Donnée CALCULÉE, jamais stockée (Partie 6.1).
   */
  async tempsAttenteMoyen(codeService, date) {
    const tickets = (await this.ticketDAO.terminesDuJour(date)).filter(
      (t) => t.codeService === codeService && t.tempsAttente() !== null
    );
    if (tickets.length === 0) return null;
    const somme = tickets.reduce((acc, t) => acc + t.tempsAttente(), 0);
    return somme / tickets.length;
  }

  // =====================================================================
  //  LECTURES POUR LES IHM (toujours via la couche métier, jamais de SQL en IHM)
  // =====================================================================

  /** Services proposés sur la borne. */
  async servicesDisponibles() {
    return this.serviceDAO.tous();
  }

  /** File en attente des services d'un agent (poste agent). */
  async fileDeAgent(matricule) {
    const services = await this.habilitation.servicesDe(matricule);
    const date = dateDuJour(this.horloge.maintenant());
    return this.ticketDAO.listeAttente(services, date);
  }

  /** Refuse l'action si `matricule` est fourni et n'a pas appelé ce ticket. */
  async _verifierAgent(ticket, matricule) {
    if (matricule === undefined) return;
    if ((await this.ticketDAO.agentDuTicket(ticket.id)) !== matricule) {
      throw new ErreurMetier(`Le ticket ${ticket.numero} a été appelé par un autre agent`);
    }
  }

  /** Ticket en cours de l'agent, quel que soit le guichet (zone « EN COURS » du poste). */
  async enCours(matricule) {
    const date = dateDuJour(this.horloge.maintenant());
    return this.ticketDAO.enCoursAgent(matricule, date);
  }

  /** Tickets en traitement, tous agents et jours confondus (administration). */
  async ticketsOuverts() {
    return this.ticketDAO.enTraitement();
  }

  /** État de l'écran mural : appel courant + historique récent. */
  async etatMural(limite) {
    const date = dateDuJour(this.horloge.maintenant());
    const recents = await this.ticketDAO.appelsRecents(date, limite);
    return { courant: recents[0] || null, recents };
  }
}

/** Erreur métier « attendue » (règle non respectée), à mapper en HTTP 400. */
class ErreurMetier extends Error {
  constructor(message) {
    super(message);
    this.name = 'ErreurMetier';
    this.metier = true;
  }
}

module.exports = GestionnaireFile;
module.exports.ErreurMetier = ErreurMetier;
