# Plus fluide, plus léger, et prêt pour le 360 Hz

Ces deux dernières semaines, une grosse série d’améliorations du moteur et du stockage a été préparée autour de la fluidité, de la mémoire et des écrans haute fréquence. Tout est désormais en ligne sur le site principal.

## Deux fois moins de mémoire navigateur grâce au stockage sur disque

Jusqu’ici, tes beatmaps, skins et replays importés restaient chargés dans la mémoire JavaScript du navigateur. Ils sont désormais rangés dans le stockage privé sur disque du navigateur (OPFS) et lus uniquement au besoin. Sur nos machines de test avec de vraies bibliothèques, la mémoire JavaScript est divisée environ par deux, et une base de métadonnées inutilisée de 86 Mo n’est plus chargée non plus.

Tes fichiers existants migrent automatiquement au premier lancement après la mise à jour (cette étape unique peut prendre quelques secondes si tu as beaucoup de beatmaps). Les sauvegardes locales ne tournent désormais que lorsqu’il y a vraiment eu des changements, et se mettent en pause pendant une partie.

## Rendu plus léger et beaucoup moins de pauses mémoire

Une grande partie du rendu WebGL2 a été regroupée et mise en cache, les effets de flou ont été allégés, les envois de textures ne saturent plus la mémoire managée et les renderbuffers WebGL ne sont plus recréés à chaque image. Résultat : beaucoup moins d’allocations dans les menus, la sélection de musiques et en jeu, et des pauses de nettoyage mémoire fortement réduites.

## Cadencement direct, gameplay jusqu’à 360 Hz et audio dynamique

- **Cadencement direct sur l’écran** : chaque image est maintenant dessinée directement dans le rafraîchissement du navigateur, sans étape d’attente intermédiaire.
- **Jusqu’à 360 Hz en partie** : sur les écrans haute fréquence, la logique de jeu monte désormais jusqu’à 360 Hz au lieu de rester plafonnée à 240 Hz, ce qui réduit nettement les images répétées sur les écrans 240–360 Hz tout en gardant les menus légers pour ménager le processeur et la carte graphique.
- **Fréquence audio automatique** : le thread audio tourne à 500 Hz dans les menus pour économiser le processeur, puis passe automatiquement à 1000 Hz dès qu’une partie commence (avec jusqu’à 64 voix directes simultanées) pour garder des sons de frappe précis sans alourdir les portables hors jeu.
- **Beatmaps très denses** : le tri des objets actifs et la réutilisation des pools ont été optimisés pour limiter les allocations sur les streams très chargés et les replays denses.

Comme toujours, si tu remarques une régression ou un souci sur ta configuration, n’hésite pas à nous le signaler via [Signaler un problème](/wiki/Reporting_a_problem).
