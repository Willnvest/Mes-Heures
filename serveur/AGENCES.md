# Agences d'intérim : comment sont gérées les règles de paie

Les règles sont décrites dans `src/app.js`, objet `AGENCIES`, **sans code** : il suffit de remplir des valeurs.

| Agence   | Statut                    | Justificatifs |
|----------|---------------------------|---------------|
| Accesud  | Vérifiées sur documents   | bulletin + relevé mensuel d'octobre 2026 (à passer « validées » après le contrôle de novembre) |
| Adecco   | Non renseignées           | en attente : bulletin + relevé détaillé du même mois (collègue) |
| Manpower | Non renseignées           | aucun document |
| Autre    | Non renseignées           | — |

Statuts possibles : `non_renseigne`, `a_verifier`, `verifie` (contrôlé sur un mois de documents), `valide` (plusieurs mois).

## Sans justificatif
Une agence sans règles utilise `PROVISIONAL` : uniquement des minimums du Code du travail
(heures sup +25 %/+50 % au-delà de 35 h, IFM et ICCP 10 %, plage de nuit légale 21h-6h), **aucune** majoration
de nuit, dimanche ou férié, cotisations 22 % (ordre de grandeur). Les montants sont alors affichés
« provisoires » partout (en-tête, Mon salaire, exports). Les règles Accesud ne sont jamais copiées.

## Ajouter les règles d'une agence à réception des documents
1. Comparer le relevé d'heures et le bulletin du même mois (comme pour Accesud en octobre).
2. Remplir `rules` (mêmes rubriques que pour Accesud), `sources`, `status: 'verifie'`, et passer `version` à 1.
3. Ajouter un test qui reproduit le bulletin (brut et net) au centime près.
4. Publier. Les salariés de cette agence qui n'ont pas modifié leurs réglages reçoivent les règles automatiquement.

## Ce que chaque salarié peut régler lui-même
Taux horaire (avec date de début, pour une nouvelle mission), heures normales par semaine, heures sup (2 tranches),
majorations nuit / dimanche / férié / samedi, IFM, ICCP, cotisations, impôt à la source, et ses **primes et indemnités**
(par heure, par jour ou par mois, soumises ou non à cotisations, comptées ou non dans l'IFM/ICCP).
Chaque modification crée une nouvelle version datée (les mois passés ne bougent pas), passe par un avertissement
et un récapitulatif, est inscrite dans l'historique et peut être annulée.
