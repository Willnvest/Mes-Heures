# Agences d'intérim : comment sont gérées les règles de paie

Les règles sont décrites dans `src/app.js`, objet `AGENCIES`, **sans code** : il suffit de remplir des valeurs.
Chaque agence a un profil indépendant et un statut par groupe de règles.

| Agence   | Statut global            | Comptage / majorations / heures sup | IFM-ICCP | Cotisations | Justificatifs |
|----------|--------------------------|-------------------------------------|----------|-------------|---------------|
| Accesud  | Vérifié sur justificatifs | vérifiés                            | à vérifier (10 %) | vérifiées (17,9 %) | bulletin + relevé d'octobre 2026 ; novembre à contrôler |
| Adecco   | Provisoire               | **repris d'Accesud (provisoire)**   | 10 % minimum légal (provisoire) | 22 % ordre de grandeur (provisoire) | en attente : relevé détaillé + bulletin du même mois |
| Manpower | Provisoire               | **repris d'Accesud (provisoire)**   | 10 % minimum légal (provisoire) | 22 % ordre de grandeur (provisoire) | aucun document |
| Autre    | Non renseigné            | minimums légaux, aucune majoration  | 10 %     | 22 %        | — |

Statuts possibles : `non_renseigne`, `provisoire`, `a_verifier`, `verifie` (justificatifs d'un mois), `valide` (plusieurs mois).
Tant qu'une agence n'est pas vérifiée, ses montants sont affichés « provisoires » partout (en-tête, Mon salaire, exports).

Les éléments **individuels** ne sont jamais copiés d'une agence à l'autre : taux horaire, primes et indemnités,
impôt à la source restent ceux du salarié.

## Intégrer les règles d'une agence à réception des documents
1. Comparer le relevé d'heures et le bulletin du même mois (comme pour Accesud en octobre).
2. Remplacer `provisionalAgency('Adecco')` par un profil complet : `rules`, `sources`, statuts de `groups`, `status: 'verifie'`, `version: 2`.
3. Ajouter un test qui reproduit le bulletin (brut et net) au centime près.
4. Publier. Les salariés de cette agence qui n'ont pas modifié leurs réglages reçoivent les règles automatiquement,
   et **tous leurs mois sont recalculés** à partir de leurs heures (aucune ressaisie).

## Changements faits par le salarié
- **Changer d'agence** (Profil) : par défaut, tous les mois sont recalculés avec la nouvelle agence (correction d'une
  erreur de choix). Une case permet de ne l'appliquer qu'à partir du mois en cours (vrai changement d'agence).
- **Taux, majorations, primes** : au moment de confirmer, le salarié choisit « Tous mes mois » (par défaut, tout est
  recalculé) ou « à partir de ce mois-ci / d'une date » (nouvelle mission).
- Les heures saisies ne sont jamais modifiées : les montants sont toujours recalculés à partir d'elles.
- Chaque changement est inscrit dans l'historique (Réglages) avec sa portée, et peut être annulé.
