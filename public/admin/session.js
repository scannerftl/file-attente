/* Session administrateur : déconnexion, et retour à l'écran de connexion dès
   que le serveur répond 401 (session expirée ou serveur redémarré). */
(function () {
  const fetchOrigine = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const r = await fetchOrigine(...args);
    if (r.status === 401) location.href = '/admin/connexion.html';
    return r;
  };

  document.getElementById('btn-deconnexion').addEventListener('click', async () => {
    try {
      const r = await fetchOrigine('/api/admin/deconnexion', { method: 'POST' });
      if (!r.ok) throw new Error();
      location.href = '/admin/connexion.html';
    } catch (_) {
      alert('Déconnexion impossible : le serveur ne répond pas.');
    }
  });
})();
