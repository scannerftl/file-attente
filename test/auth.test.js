'use strict';

/**
 * Tests de l'authentification de l'administration (routes réelles, HTTP).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { creerContexte } = require('../server/contexte');
const { creerRoutes } = require('../server/api/routes');
const { creerAuthAdmin } = require('../server/api/authAdmin');

const MDP = 'mot-de-passe-test';

async function serveurTest(t, motDePasse = MDP) {
  const horloge = { ms: Date.now() };
  const ctx = await creerContexte({ driver: 'sqlite', chemin: ':memory:', seed: true });
  const app = express();
  app.use(express.json());
  app.use('/api', creerRoutes(ctx, creerAuthAdmin({ motDePasse, maintenant: () => horloge.ms })));
  const serveur = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  t.after(() => { serveur.close(); serveur.closeAllConnections(); });

  const appel = (methode, chemin, corps, cookie) =>
    fetch(`http://127.0.0.1:${serveur.address().port}/api${chemin}`, {
      method: methode,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: corps ? JSON.stringify(corps) : undefined,
    });
  const connexion = (mdp = MDP) => appel('POST', '/admin/connexion', { motDePasse: mdp });
  return { appel, connexion, horloge };
}

const cookieDe = (r) => r.headers.get('set-cookie').split(';')[0];

test('A1 — sans connexion, toutes les routes d\'administration sont refusées', async (t) => {
  const { appel } = await serveurTest(t);
  const routes = [
    ['POST', '/services'], ['PUT', '/services/RET'], ['DELETE', '/services/RET'],
    ['POST', '/agents'], ['PUT', '/agents/A001'], ['DELETE', '/agents/A001'],
    ['POST', '/guichets'], ['PUT', '/guichets/1'], ['DELETE', '/guichets/1'],
    ['GET', '/habilitations'], ['POST', '/habilitations'], ['DELETE', '/habilitations/A001/RET'],
    ['POST', '/abandons'], ['GET', '/stats'],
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

test('A2 — borne, poste et mural fonctionnent sans connexion', async (t) => {
  const { appel } = await serveurTest(t);
  for (const chemin of ['/services', '/agents', '/guichets', '/marque', '/mural', '/file?matricule=A001', '/en-cours?guichet=1']) {
    assert.equal((await appel('GET', chemin)).status, 200, chemin);
  }
  assert.equal((await appel('POST', '/tickets', { codeService: 'RET' })).status, 201);
  assert.equal((await appel('POST', '/appeler', { matricule: 'A001', guichet: 1 })).status, 200);
  assert.equal((await appel('POST', '/debuter', { num: 1 })).status, 200);
  await new Promise((ok) => setTimeout(ok, 5)); // RG7 : fin strictement après l'appel
  assert.equal((await appel('POST', '/cloturer', { num: 1 })).status, 200);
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
