# Mes heures

Relevé d'heures et estimation du salaire (nuit 22h–5h, dimanches et fériés payés double, heures sup +25 % puis +50 %).

Application web installable : ouvrir le site sur le téléphone puis appuyer sur **Installer** (Android) ou **Partager → Sur l'écran d'accueil** (iPhone).
Les données restent sur le téléphone. L'application se met à jour automatiquement.


## Journal des versions
- **22 décembre 2026 — v26 (sécurité)** : les bibliothèques (connexion Supabase 2.49.4, jsPDF 4.2.1, jspdf-autotable 5.0.9,
  SheetJS 0.20.3) et la police Manrope sont servies par l'application (`vendor/`, licences jointes) : plus aucun appel à
  jsDelivr, cdnjs ou Google Fonts. jsPDF 2.5.1 et SheetJS 0.18.5 avaient des failles publiées. Politique de sécurité (CSP)
  sur l'application, l'administration et la page de partage : seuls les scripts du site s'exécutent, connexions limitées
  au serveur Supabase de MES HEURES. `python build.py` recalcule la CSP ; `python build.py --verifier` contrôle pages,
  empreintes des bibliothèques et absence de ressource externe. Hors connexion, la copie de la version en cours est
  servie avant les anciennes. Aucun changement serveur, aucune donnée modifiée.
- **v25 (en préparation)** :
  - Restauration en un clic de la dernière version stable (v24, commit 9affc95) depuis le centre d'administration :
    fonction serveur `serveur/fonctions/restauration/` (administrateur + double authentification + mot RESTAURER),
    nouveau commit au-dessus de l'historique, jamais de modification de la base de données.
  - Mot de passe oublié : écran dédié, réponse identique que le compte existe ou non, liens expirés ou déjà utilisés
    signalés, code de double authentification exigé pour les comptes protégés, autres appareils déconnectés.
  - Moteur de paie détaillé (interrupteur du centre d'administration, éteint par défaut) : cotisations ligne par ligne,
    niveau de fiabilité, acompte et autres retenues, exports PDF et Excel détaillés.
- **15 décembre 2026 — v24** :
  - Double authentification du centre d'administration utilisable depuis un seul téléphone : clé à copier,
    saisie manuelle guidée, QR code corrigé, activations abandonnées supprimées, clé jamais conservée,
    remplacement de clé. Journal serveur facultatif : `serveur/v24-mfa-journal.sql` (retour arrière
    `serveur/v24-retour-arriere.sql`). Perte du téléphone : `serveur/mfa-recuperation.sql`.
  - Cotisations salariales 19,94 % : Accesud calibré sur le bulletin de novembre 2026, Adecco et Manpower
    provisoires. Mise à jour automatique des réglages existants avec historique ; un taux saisi à la main est
    conservé. Le taux est indiqué dans les exports PDF et Excel.
  - Export CSV du registre (centre d'administration) protégé contre les formules de tableur.
- **8 décembre 2026 (5) — v23** : partage par un lien unique, identique pour tous
  (`https://willnvest.github.io/Mes-Heures/partage`, page `partage/` qui ouvre l'application). Plus de lien
  personnel, de code ni de classement des parrains ; les anciens liens `?r=CODE` ouvrent l'application sans
  parrainage. Données historiques conservées dans Supabase (aucune suppression, aucun changement serveur).
- **8 décembre 2026 (4) — v22** :
  - Administration ouverte depuis Réglages (visible seulement si le serveur confirme le compte administrateur ;
    session de l'application réutilisée sans jeton dans l'adresse ; l'adresse indépendante `admin/` reste).
  - Inscription : nom, prénom, téléphone, n° d'intérimaire et agence obligatoires ; les comptes existants les
    complètent à l'ouverture suivante (rien n'est effacé). Migration `serveur/v22-profil.sql`,
    retour arrière `serveur/v22-retour-arriere.sql`.
  - Retour : depuis l'écran principal, un seul appui quitte l'application (plus de question ni de double appui).
  - Masquage des montants : l'œil est présent sur chaque carte qui affiche des montants (dont le taux horaire du
    Profil, qui ne pouvait plus être remasqué) ; un seul état global.
  - Verrouillage facultatif par l'authentification du téléphone (WebAuthn : empreinte, visage ou code, choisi par
    le téléphone), délais Immédiatement / 1 / 5 / 15 min, secours par mot de passe ; aucune donnée biométrique.
- **8 décembre 2026 (3)** : centre d'administration indépendant (`admin/`) : registre des comptes, statistiques réelles,
  partage traçable et parrainage, arrêt général et réactivation, 16 interrupteurs par fonctionnalité, journal protégé,
  suspension de compte, double authentification. Migration `serveur/admin.sql` (voir `serveur/ADMIN.md`).
- **8 décembre 2026 (2)** : mode confidentialité des salaires. Un œil masque ou affiche tous les montants
  (tableau de bord, Mon salaire, primes, taux, historique) ; les heures restent visibles ; masqué par défaut à
  l'ouverture (réglable dans Réglages) ; préférence gardée sur le téléphone uniquement ; calculs et exports inchangés.
- **8 décembre 2026** : Adecco et Manpower reprennent provisoirement le comptage des heures et les majorations d'Accesud
  (statut « Provisoire » par groupe de règles) ; recalcul de tous les mois après un changement d'agence ou de réglages
  (choix « tous mes mois » ou « à partir de… ») ; touche et geste Retour (historique réel, question avant de quitter,
  protection des saisies) ; calendrier : appui long (afficher, modifier, copier, sélectionner, supprimer), sélection
  multiple, suppression multiple avec annulation, copie vers un ou plusieurs jours, copie d'une période, conflits ;
  état du serveur et bouton « Tester la connexion » dans Profil.
- **2 décembre 2026** : gestion multi-agences (profils de règles déclaratifs et statuts de validation, paramètres provisoires
  légaux pour les agences sans justificatif, montants marqués « provisoires »), changement d'agence daté, taux horaire daté
  (nouvelle mission), primes et indemnités, historique des modifications, page Confidentialité, message clair et accès
  hors ligne quand le serveur est en pause. Voir `serveur/SERVEUR.md`, `serveur/AGENCES.md`, `serveur/securite.sql`.
- **1er décembre 2026** : profil utilisateur, réglages protégés (verrouillage, avertissement, récapitulatif, retour arrière),
  données non envoyées conservées à la déconnexion, droits d'accès à la table (`grant … to authenticated`).
