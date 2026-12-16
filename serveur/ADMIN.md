# Centre d'administration de MES HEURES

**Adresse :** https://willnvest.github.io/Mes-Heures/admin/

Page web indépendante de l'application : elle reste accessible pendant une maintenance ou un arrêt général.
Elle se connecte à Supabase avec la clé publique uniquement ; chaque action est vérifiée par le serveur
(fonctions `admin_*` qui refusent tout compte non inscrit dans la table `admins`).

## Mise en service (une seule fois)
1. Supabase → SQL Editor → coller `serveur/admin.sql`, **remplacer `VOTRE_EMAIL`** par l'e-mail de votre compte Mes heures → Run.
   Le résultat affiche l'administrateur, le nombre de comptes repris dans le registre et le nombre de lignes sauvegardées.
2. Ouvrir le centre d'administration, se connecter avec ce compte.
3. Paramètres → renseigner l'adresse de contact de la page Confidentialité ; activer la double authentification (recommandé).

Retour arrière en cas de problème : `serveur/admin-retour-arriere.sql` (ne supprime aucune donnée).
Sauvegarde faite par la migration : table `sauvegarde_user_data_20261208` (inaccessible depuis l'application).

## Ce que la migration ajoute
| Élément | Rôle |
|---|---|
| `admins` | liste des comptes administrateurs |
| `app_config` | arrêt général, message, date estimée, interrupteurs, contact (lecture publique, écriture admin) |
| `admin_log` | journal de toutes les actions d'administration (avec l'état d'avant, pour restaurer) |
| `user_registry` | registre des comptes (même identifiant que le compte), statut, dates, appareil, version, parrainage |
| `activity_days` | une ligne par compte et par jour : ouvertures et enregistrements |
| `link_visits`, `share_events` | visites des liens personnels (visiteur anonyme) et partages faits depuis l'appli |
| `stats_comptes_supprimes` | compteur anonyme des comptes supprimés, par mois |
| déclencheur sur `auth.users` | ajoute chaque nouveau compte au registre ; refuse l'inscription si elle est coupée |
| règles RLS de `user_data` | écriture refusée pendant un arrêt, si la synchronisation ou la connexion est coupée, ou si le compte est suspendu |

Aucune Edge Function n'est nécessaire : tout est fait par des fonctions SQL protégées (aucun coût supplémentaire).

## Définitions des statistiques
- **Actif** : a ajouté, modifié ou supprimé au moins une journée d'heures dans la période (une ouverture, une inscription ou un réglage ne comptent pas).
- **A ouvert l'appli** : l'a ouverte connecté, ce jour-là.
- **Récurrent** : actif ou présent au moins 2 jours différents sur 30 jours.
- **Taux de retour** : part des comptes inscrits depuis 7 jours ou plus revenus un autre jour que celui de l'inscription.
- Les mesures d'activité commencent à la mise en service ; les inscriptions passées sont reprises avec leur vraie date.

## Interrupteurs
inscription*, connexion*, calendrier, saisie, modification, import (coller un planning), relevé, salaire, export PDF,
export Excel, profil, réglages, synchronisation*, partage, copie de secours, mesure d'activité*.
(* = aussi bloqué côté serveur). L'application n'a pas de notifications : il n'y a donc pas d'interrupteur pour elles.
Les applications ouvertes relisent la configuration toutes les minutes et au retour au premier plan ; la dernière
configuration connue est gardée si le serveur ne répond pas.

## Secours si le centre est inaccessible
Supabase → SQL Editor : `update public.app_config set maintenance = true where id = 1;` (arrêt) ou `= false` (reprise).

## v22 : informations obligatoires du profil
1. Supabase → SQL Editor → New query → coller **tout** `serveur/v22-profil.sql` → Run (aucun e-mail à remplacer).
2. Résultat attendu : `comptes_dans_le_registre` = nombre de comptes, `comptes_sauvegardes` = le même nombre,
   `profils_complets` = 0 (les comptes se complètent à leur prochaine ouverture).
3. Retour arrière éventuel : `serveur/v22-retour-arriere.sql` (garde les données saisies).
Si l'application v22 est publiée avant ce script, personne n'est bloqué : les informations saisies restent sur le
téléphone et partent automatiquement dès que le script a été lancé.

## v24 : double authentification
- Activation : centre d'administration → Paramètres → « Activer la double authentification ». Depuis un seul
  téléphone, il suffit de copier la clé et de l'ajouter à l'application d'authentification en saisie manuelle
  (TOTP, 6 chiffres, 30 s). Le QR code ne sert que pour un autre appareil. La double authentification n'est active
  qu'après la validation d'un code à 6 chiffres par le serveur.
- Une activation commencée et non validée est supprimée à la tentative suivante, avec une nouvelle clé.
- Journal (facultatif) : `serveur/v24-mfa-journal.sql`, additif, une seule transaction, retour arrière
  `serveur/v24-retour-arriere.sql`. Il inscrit les étapes au journal d'administration, jamais la clé.
- Téléphone perdu : `serveur/mfa-recuperation.sql`, à lancer depuis le tableau de bord Supabase (remplacer
  `VOTRE_EMAIL`), puis réactiver tout de suite. Il n'existe pas de codes de récupération dans Supabase.

## v25 : restauration de la dernière version stable
- Prérequis (une fois) : fonction `restauration` installée sur Supabase (`serveur/fonctions/restauration/index.ts`,
  vérification du jeton active) et secret `GITHUB_TOKEN` (jeton GitHub limité aux dépôts `mes-heures` et
  `mes-heures-preprod`, Contents en lecture-écriture). Le jeton n'est jamais envoyé au téléphone.
- Utilisation : centre d'administration → Paramètres → « Restaurer la dernière version stable ». La carte affiche la
  version en ligne, la version sauvegardée, la date, le commit, l'intégrité et la disponibilité. Seul un administrateur
  connecté avec la double authentification peut confirmer, en écrivant RESTAURER.
- Effet : le code de l'application revient à la v24 pour tous les téléphones en 1 à 5 minutes. Le centre
  d'administration et le dossier `serveur/` restent dans leur version récente. Aucune donnée n'est modifiée.
  L'historique Git est conservé : la version récente reste récupérable.
- Le moteur de paie détaillé s'éteint aussi dans le centre (Fonctionnalités) sans aucune restauration.
