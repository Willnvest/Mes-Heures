/* ====================== Installation et mises à jour ====================== */
{
  const box = document.getElementById('install');
  const ua = navigator.userAgent;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const ios = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /android/i.test(ua);
  const samsung = /SamsungBrowser/i.test(ua);
  const inApp = /FBAN|FBAV|Instagram|Line\/|Snapchat|; wv\)|WhatsApp/i.test(ua) || (ios && !/Safari/i.test(ua));
  let later = false; try { later = sessionStorage.getItem('install-later') === '1'; } catch (e) {}
  let deferred = null;
  const show = (html) => { box.innerHTML = html + '<button class="no" data-i="no" aria-label="Plus tard">✕</button>'; box.className = 'show'; };
  const steps = () => {
    if (inApp) return show(`<p>Pour installer l'application, ouvrez ce lien dans <b>${ios ? 'Safari' : 'Chrome'}</b> : touchez <b>${ios ? '⋯ ou ⬆︎' : '⋮'}</b> puis <b>« Ouvrir dans ${ios ? 'Safari' : 'Chrome'} »</b>.</p>`);
    if (ios) return show('<p>Pour l\'avoir sur l\'écran d\'accueil : touchez <b>Partager</b> ⬆︎ en bas, puis <b>« Sur l\'écran d\'accueil »</b>, puis <b>Ajouter</b>.</p>');
    if (samsung) return show('<p>Pour l\'avoir sur l\'écran d\'accueil : touchez le menu <b>≡</b>, puis <b>« Ajouter la page à » → « Écran d\'accueil »</b>.</p>');
    if (android) return show('<p>Pour l\'avoir sur l\'écran d\'accueil : touchez <b>⋮</b> en haut à droite, puis <b>« Ajouter à l\'écran d\'accueil »</b> (ou « Installer l\'application »).</p>');
  };
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); deferred = e;
    if (standalone || later) return;
    show('<p>Ajouter « Mes heures » sur l\'écran d\'accueil de ce téléphone</p><button class="go" data-i="go">Installer</button>');
  });
  box.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-i]'); if (!t) return;
    if (t.dataset.i === 'go' && deferred) {
      deferred.prompt(); const r = await deferred.userChoice; deferred = null;
      if (r.outcome === 'accepted') { box.className = ''; toast('Installée : l\'icône « Mes heures » est sur votre écran d\'accueil.'); }
      else steps();
    } else { box.className = ''; try { sessionStorage.setItem('install-later', '1'); } catch (e2) {} }
  });
  window.addEventListener('appinstalled', () => { box.className = ''; });
  // Si le navigateur ne propose pas l'installation automatique, on affiche la marche à suivre.
  if (!standalone && !later) setTimeout(() => { if (!deferred && !box.className) steps(); }, ios || inApp ? 300 : 2500);
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
      setInterval(() => reg?.update?.().catch(() => {}), 60 * 60 * 1000);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg?.update?.().catch(() => {}); });
    }).catch(() => {});
  }
}

</script>
</body>
</html>
