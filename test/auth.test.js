'use strict';

/**
 * Tests de l'authentification administrateur et agent (routes réelles, HTTP).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { creerContexte } = require('../server/contexte');
const { creerRoutes } = require('../server/api/routes');
const { creerAuth } = require('../server/api/auth');

const MDP = 'mot-de-passe-test';

async function serveurTest(t, motDePasse = MDP) {
  const horloge = { ms: Date.now() };
  const ctx = await creerContexte({ driver: 'sqlite', chemin: ':memory:', seed: true });
  const app = express();
  app.use(express.json());
  app.use('/api', creerRoutes(ctx, creerAuth(ctx, { motDePasse, maintenant: () => horloge.ms })));
  const serveur = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  t.after(() => { serveur.close(); serveur.closeAllConnections(); });

  const appel = (methode, chemin, corps, cookie) =>
    fetch(`http://127.0.0.1:${serveur.address().port}/api${chemin}`, {
      method: methode,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: corps ? JSON.stringify(corps) : undefined,
    });
  const connexion = (mdp = MDP) => appel('POST', '/admin/connexion', { motDePasse: mdp });
  const connexionAgent = (matricule, code) => appel('POST', '/poste/connexion', { matricule, code });
  return { appel, connexion, connexionAgent, horloge, ctx };
}

const cookieDe = (r) => r.headers.get('set-cookie').split(';')[0];

test('A1 — sans connexion, toutes les routes d\'administration sont refusées', async (t) => {
  const { appel } = await serveurTest(t);
  const routes = [
    ['POST', '/services'], ['PUT', '/services/RET'], ['DELETE', '/services/RET'],
    ['GET', '/agents'], ['GET', '/guichets'], ['POST', '/agents'], ['PUT', '/agents/A001'], ['DELETE', '/agents/A001'],
    ['POST', '/guichets'], ['PUT', '/guichets/1'], ['DELETE', '/guichets/1'],
    ['GET', '/habilitations'], ['POST', '/habilitations'], ['DELETE', '/habilitations/A001/RET'],
    ['GET', '/tickets/ouverts'], ['POST', '/tickets/2026-01-01/1/cloturer'], ['POST', '/abandons'], ['GET', '/stats'],
    ['PUT', '/marque'], ['DELETE', '/marque'], ['POST', '/medias'],
    ['GET', '/marque/modeles'], ['GET', '/marque/modeles/defaut'],
    ['DELETE', '/SERVICES/RET'], ['GET', '/stats/'],
  ];
  for (const [methode, chemin] of routes) {
    assert.equal((await appel(methode, chemin)).status, 401, `${methode} ${chemin}`);
  }
  const faux = await appel('GET', '/stats', null, 'admin_session=faux');
  assert.equal(faux.status, 401, 'jeton inventé refusé');
});

test('A2 — borne et mural fonctionnent sans connexion, pas le poste agent', async (t) => {
  const { appel, connexion } = await serveurTest(t);
  for (const chemin of ['/services', '/marque', '/mural']) {
    assert.equal((await appel('GET', chemin)).status, 200, chemin);
  }
  assert.equal((await appel('POST', '/tickets', { codeService: 'RET' })).status, 201);

  const admin = cookieDe(await connexion());
  for (const cookie of [undefined, admin]) {
    assert.equal((await appel('GET', '/file?matricule=A001', null, cookie)).status, 401);
    assert.equal((await appel('GET', '/en-cours?guichet=1', null, cookie)).status, 401);
    assert.equal((await appel('POST', '/appeler', { matricule: 'A001', guichet: 1 }, cookie)).status, 401);
    assert.equal((await appel('POST', '/debuter', { num: 1 }, cookie)).status, 401);
    assert.equal((await appel('POST', '/cloturer', { num: 1 }, cookie)).status, 401);
  }
});

test('A3 — connexion, accès, déconnexion et expiration après 8 h', async (t) => {
  const { appel, connexion, horloge } = await serveurTest(t);
  const r = await connexion();
  assert.equal(r.status, 200);
  assert.match(r.headers.get('set-cookie'), /HttpOnly/);
  assert.match(r.headers.get('set-cookie'), /SameSite=Strict/);

  const cookie = cookieDe(r);
  assert.equal((await appel('GET', '/stats', null, cookie)).status, 200);
  await appel('POST', '/admin/deconnexion', null, cookie);
  assert.equal((await appel('GET', '/stats', null, cookie)).status, 401, 'jeton invalidé côté serveur');

  const cookie2 = cookieDe(await connexion());
  horloge.ms += 8 * 60 * 60 * 1000;
  assert.equal((await appel('GET', '/stats', null, cookie2)).status, 401, 'session expirée');
});

test('A4 — 5 échecs bloquent les tentatives pendant une minute', async (t) => {
  const { connexion, horloge } = await serveurTest(t);
  for (let i = 0; i < 5; i++) assert.equal((await connexion('mauvais')).status, 401);
  assert.equal((await connexion()).status, 429, 'bloqué même avec le bon mot de passe');
  horloge.ms += 60 * 1000;
  assert.equal((await connexion()).status, 200);
});

test('A5 — mot de passe absent ou trop court : administration verrouillée', async (t) => {
  for (const mdp of ['', 'court']) {
    const { appel, connexion } = await serveurTest(t, mdp);
    assert.equal((await connexion(mdp)).status, 503);
    assert.equal((await appel('GET', '/stats')).status, 401);
  }
});

test('A6 — le responsable attribue un code, l\'agent traite un ticket avec', async (t) => {
  const { appel, connexion, connexionAgent, ctx } = await serveurTest(t);
  assert.equal((await connexionAgent('A001', '')).status, 401, 'aucun code attribué');

  const admin = cookieDe(await connexion());
  assert.equal((await appel('PUT', '/agents/A001', { nom: 'Alice', code: '12345' }, admin)).status, 400, 'code trop court');
  assert.equal((await appel('PUT', '/agents/A001', { nom: 'Alice', code: '483920' }, admin)).status, 200);
  const liste = await (await appel('GET', '/agents', null, admin)).json();
  assert.equal(liste.find((a) => a.matricule === 'A001').codeDefini, true);
  assert.equal(liste.find((a) => a.matricule === 'A002').codeDefini, false);
  assert.doesNotMatch(await ctx.codes.codeAgentDAO.trouver('A001'), /483920/, 'code jamais stocké en clair');

  assert.equal((await connexionAgent('A001', 'mauvais')).status, 401);
  assert.equal((await connexionAgent('A002', '483920')).status, 401);
  const r = await connexionAgent('A001', '483920');
  assert.deepEqual((await r.clone().json()).agent.services.sort(), ['OUV', 'RET']);
  const agent = cookieDe(r);

  await appel('POST', '/tickets', { codeService: 'RET' });
  assert.equal((await appel('GET', '/guichets', null, agent)).status, 200);
  assert.equal((await appel('POST', '/appeler', { guichet: 1 }, agent)).status, 200);
  assert.equal((await appel('POST', '/debuter', { num: 1 }, agent)).status, 200);
  await new Promise((ok) => setTimeout(ok, 5)); // RG7 : fin strictement après l'appel
  assert.equal((await appel('POST', '/cloturer', { num: 1 }, agent)).status, 200);
  assert.equal((await appel('GET', '/stats', null, agent)).status, 401, 'un agent n\'est pas administrateur');
  assert.equal((await appel('GET', '/agents', null, agent)).status, 401);
});

test('A7 — un agent ne peut pas agir sous le matricule d\'un collègue', async (t) => {
  const { appel, connexionAgent, ctx } = await serveurTest(t);
  await ctx.codes.definir('A001', '483920');
  const alice = cookieDe(await connexionAgent('A001', '483920'));
  await appel('POST', '/tickets', { codeService: 'CRE' }); // Alice n'est pas habilitée CRE

  assert.deepEqual(await (await appel('GET', '/file?matricule=A002', null, alice)).json(), []);
  const rep = await (await appel('POST', '/appeler', { matricule: 'A002', guichet: 1 }, alice)).json();
  assert.equal(rep.ticket, null);
});

test('A8 — changer le code, supprimer l\'agent ou se déconnecter ferme la session', async (t) => {
  const { appel, connexion, connexionAgent, horloge, ctx } = await serveurTest(t);
  const admin = cookieDe(await connexion());
  await appel('POST', '/agents', { matricule: 'A009', nom: 'Test', code: '111111' }, admin);
  const statut = async (cookie) => (await appel('GET', '/file', null, cookie)).status;

  let agent = cookieDe(await connexionAgent('A009', '111111'));
  assert.equal(await statut(agent), 200);
  await appel('PUT', '/agents/A009', { nom: 'Test', code: '222222' }, admin);
  assert.equal(await statut(agent), 401, 'code changé');

  agent = cookieDe(await connexionAgent('A009', '222222'));
  await appel('POST', '/poste/deconnexion', null, agent);
  assert.equal(await statut(agent), 401, 'déconnecté');

  agent = cookieDe(await connexionAgent('A009', '222222'));
  await appel('DELETE', '/agents/A009', null, admin);
  assert.equal(await statut(agent), 401, 'agent supprimé');
  assert.equal(await ctx.codes.codeAgentDAO.trouver('A009'), null, 'code supprimé avec l\'agent');

  await ctx.codes.definir('A001', '483920');
  agent = cookieDe(await connexionAgent('A001', '483920'));
  horloge.ms += 12 * 60 * 60 * 1000;
  assert.equal(await statut(agent), 401, 'session expirée après 12 h');
});

test('A9 — limite d\'essais par agent, même en parallèle ou après une connexion réussie', async (t) => {
  const { connexionAgent, ctx, horloge } = await serveurTest(t);
  await ctx.codes.definir('A001', '483920');
  await ctx.codes.definir('A002', '575757');

  const statuts = (await Promise.all(Array.from({ length: 10 }, () => connexionAgent('A001', 'mauvais')))).map((r) => r.status);
  assert.equal(statuts.filter((s) => s === 401).length, 5);
  assert.equal(statuts.filter((s) => s === 429).length, 5);

  assert.equal((await connexionAgent('A002', '575757')).status, 200, 'les collègues ne sont pas bloqués');
  assert.equal((await connexionAgent('A001', '483920')).status, 429, 'et ne lèvent pas le blocage');
  horloge.ms += 60 * 1000;
  assert.equal((await connexionAgent('A001', '483920')).status, 200);
});

test('A10 — un agent ne peut ni débuter ni clôturer le ticket d\'un collègue', async (t) => {
  const { appel, connexionAgent, ctx } = await serveurTest(t);
  await ctx.codes.definir('A001', '483920');
  await ctx.codes.definir('A003', '575757');
  const alice = cookieDe(await connexionAgent('A001', '483920'));
  const chloe = cookieDe(await connexionAgent('A003', '575757'));
  await appel('POST', '/tickets', { codeService: 'RET' });
  await appel('POST', '/tickets', { codeService: 'RET' });
  await appel('POST', '/appeler', { guichet: 1 }, alice);

  for (const etape of ['/debuter', '/cloturer']) {
    const r = await appel('POST', etape, { num: 1 }, chloe);
    assert.equal(r.status, 400, etape);
    assert.match((await r.json()).erreur, /autre agent/);
  }
  assert.equal((await appel('POST', '/debuter', { num: 1 }, alice)).status, 200);

  // Chloé reprend le guichet 1 : le ticket d'Alice ne s'affiche pas et ne la bloque pas.
  assert.equal(await (await appel('GET', '/en-cours', null, chloe)).json(), null);
  const rep = await (await appel('POST', '/appeler', { guichet: 1 }, chloe)).json();
  assert.equal(rep.ticket.numero, 2);

  // Alice retrouve et clôture son propre ticket.
  assert.equal((await (await appel('GET', '/en-cours', null, alice)).json()).numero, 1);
  await new Promise((ok) => setTimeout(ok, 5)); // RG7
  assert.equal((await appel('POST', '/cloturer', { num: 1 }, alice)).status, 200);
});
