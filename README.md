# Mes heures

Relevé d'heures et estimation du salaire (nuit 22h–5h, dimanches et fériés payés double, heures sup +25 % puis +50 %).

Application web installable : ouvrir le site sur le téléphone puis appuyer sur **Installer** (Android) ou **Partager → Sur l'écran d'accueil** (iPhone).
Les données restent sur le téléphone. L'application se met à jour automatiquement.


## Journal des versions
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
