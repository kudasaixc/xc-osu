# Dépannage

## Le jeu est extrêmement lent (moins de 30 images par seconde)

Presque toujours : le navigateur n'utilise pas ta carte graphique. Suis la première section de [Performances](/wiki/Performance).

## La page reste sur l'écran de chargement

- Le premier téléchargement est gros. Laisse-lui du temps sur une connexion lente, et garde l'onglet au premier plan.
- Au premier lancement après une mise à jour du stockage, la migration d'une grosse bibliothèque de beatmaps vers le stockage sur disque (OPFS) peut ajouter quelques secondes une seule fois.
- Recharge une fois. Un téléchargement interrompu en route reprend depuis le cache.
- Vérifie que le navigateur est à jour. Le jeu a besoin de WebGL2 et de mémoire partagée entre threads, absents des vieux navigateurs.
- Les fenêtres privées ont un stockage très limité et peuvent échouer. Utilise une fenêtre normale.

## « Mémoire insuffisante », ou l'onglet se ferme tout seul

Le jeu a besoin de beaucoup de mémoire. Ferme les autres onglets et applications, et essaie le préréglage *Petite config* du launcher. Sur un téléphone ou une tablette, utilise le préréglage *iPhone / iPad* du launcher ; certains appareils ne peuvent malgré tout pas tenir le jeu.

## Mes beatmaps et mes réglages ont disparu

Ils sont enregistrés par le navigateur pour ce site. Ils sont perdus si les données du site ont été effacées, si tu es en fenêtre privée, ou si tu as changé de navigateur ou de profil. Tu peux conserver une copie via la section *Données, sauvegardes et réinitialisation* du launcher. Ton compte et tes scores sont sur le serveur et ne sont pas touchés.

## Pas de son

Clique une fois dans le jeu : les navigateurs bloquent le son tant qu'on n'a pas interagi avec la page. Plus de détails sur la page [Son](/wiki/Sound).

## Une touche reste coincée, ou la molette change le volume

Une touche de modification était enfoncée quand la fenêtre a perdu le focus. Appuie puis relâche une fois `Alt`, `Ctrl` et `Maj`.

## Échap quitte le plein écran au lieu de mettre en pause

Dans Firefox et Safari, on ne peut pas l'empêcher. Dans les navigateurs Chromium, un appui bref arrive au jeu et un appui long quitte le plein écran.

## Les téléchargements de beatmaps échouent

Les miroirs de beatmaps sont parfois indisponibles. Réessaie une minute plus tard.

## Je n'arrive pas à me connecter

Les comptes sont propres à xc-osu!. Un compte du jeu officiel n'existe pas ici : inscris-toi.

## Toujours bloqué

Voir [Signaler un problème](/wiki/Reporting_a_problem).
