# Serveur (Supabase) : fonctionnement, pause, surveillance et reprise

## Ce que l'application utilise chez Supabase
- **Auth** (connexion par e-mail + mot de passe, « mot de passe oublié »).
- **Base de données** : une seule table `public.user_data` (une ligne par compte : `user_id`, `state` en JSON, `updated_at`),
  protégée par des règles RLS (chacun ne lit et n'écrit que sa ligne) et la fonction `delete_my_account()`.
- Rien d'autre : pas de stockage de fichiers, pas de fonctions serveur, pas de tâches planifiées.

## Ce qui peut interrompre le service
1. **Pause du plan gratuit** : Supabase met en pause un projet gratuit dont la base a eu trop peu d'activité pendant 7 jours.
   Quelques utilisations par jour suffisent normalement à l'éviter. Une équipe qui saisit ses heures chaque semaine
   ne devrait pas être concernée ; le risque existe surtout pendant les congés.
2. Incident chez Supabase (voir https://status.supabase.com).
3. Panne de réseau du téléphone.

## Conséquences d'une pause
- Les données et les comptes **ne sont pas perdus** : le projet reprend « dans son état précédent, données et configuration comprises ».
- Pendant la pause, le serveur répond par le code 540 : connexion, inscription, envoi et « mot de passe oublié » échouent.
- **Dans l'application** (depuis cette version) : chacun continue à voir et saisir ses heures sur son téléphone ;
  l'écran Profil affiche « Le serveur est en pause… » ; tout part automatiquement à la reprise.
  Une personne déconnectée ou un nouveau téléphone ne peut pas se connecter avant la reprise.

## Comment être averti
- Supabase envoie **un e-mail d'avertissement environ une semaine avant la pause**, puis un e-mail de confirmation,
  à l'adresse du compte Supabase du propriétaire. → Vérifier que cette adresse est lue (et pas filtrée en spam).
- Dans l'application, n'importe quel utilisateur voit le message « serveur en pause » dans Profil et peut prévenir.
- Volontairement, **aucun « ping » automatique** n'a été mis en place : des requêtes artificielles pour contourner
  la règle d'inactivité iraient contre l'esprit du plan gratuit.

## Procédure de reprise (2 minutes)
1. Ouvrir https://supabase.com/dashboard et se connecter.
2. Choisir l'organisation, puis le projet (il porte un badge « Paused »).
3. Toucher **Resume project** (ou « Restore project ») et confirmer. Attendre quelques minutes que le projet redevienne vert.
4. Ouvrir l'application : dans Profil, toucher « Réessayer » si besoin. Les données saisies pendant la pause partent.
- Délai pour reprendre : la documentation Supabase indique jusqu'à 1 an (une ancienne version disait 90 jours).
  Ne pas attendre : reprendre dès l'e-mail de confirmation.
- Le plan gratuit n'a **pas de sauvegardes téléchargeables**. Filet de sécurité : chacun peut faire
  « Profil → Copie de secours → Sauvegarder ».

## Solution la plus économique et fiable
- **Rester sur le plan gratuit** tant que l'équipe utilise l'application chaque semaine, avec la surveillance ci-dessus.
- Si une interruption devient inacceptable : **plan Pro, 25 $ par mois** (crédit de calcul de 10 $ inclus, qui couvre ce projet).
  Il supprime la pause et ajoute 7 jours de sauvegardes quotidiennes. C'est la seule solution fiable pour éviter
  la pause sans contourner les règles.

## Vérification de sécurité
Lancer `serveur/securite.sql` dans le SQL Editor : toutes les lignes du résultat doivent indiquer « OK ».
