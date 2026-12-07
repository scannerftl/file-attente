/* Écran de connexion de l'administration. */
(function () {
  const champ = document.getElementById('mot-de-passe');
  const bouton = document.getElementById('btn-connexion');
  const message = document.getElementById('connexion-message');

  API.get('/api/admin/session').then((s) => {
    if (s.connecte) location.replace('/admin/');
    else if (!s.configure) {
      champ.disabled = true;
      bouton.disabled = true;
      message.textContent = 'Administration verrouillée : aucun mot de passe valide n\'est défini sur le serveur (ADMIN_PASSWORD, 8 caractères minimum).';
    }
  }).catch(() => { message.textContent = 'Le serveur ne répond pas.'; });

  document.getElementById('form-connexion').addEventListener('submit', async (e) => {
    e.preventDefault();
    bouton.disabled = true;
    message.textContent = '';
    try {
      await API.post('/api/admin/connexion', { motDePasse: champ.value });
      location.replace('/admin/');
    } catch (err) {
      message.textContent = err.message;
      bouton.disabled = false;
      champ.select();
    }
  });
})();
