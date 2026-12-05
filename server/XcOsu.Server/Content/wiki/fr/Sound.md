# Son

## Latence

Le délai entre l'appui sur une touche et son bruit de frappe a deux parts. Celle du jeu est petite. Celle du navigateur et du périphérique audio tourne autour de 50 ms sur un ordinateur avec une sortie filaire, et une page web ne peut pas la réduire.

Ce que tu peux faire :

- **Utilise un casque filaire ou des enceintes.** Le Bluetooth ajoute 100 ms ou plus.
- Dans les options audio du launcher, garde la latence sur *interactive*. Par défaut, le thread audio tourne à 500 Hz dans les menus pour économiser le processeur et passe automatiquement à 1000 Hz en partie pour des sons de frappe réactifs.
- Ferme les autres applications qui utilisent le périphérique audio en mode exclusif ou à faible latence.
- Si les notes te semblent toujours en avance ou en retard, règle le décalage audio dans les paramètres du jeu.

## Grésillements et coupures

Un grésillement signifie que le thread audio n'a pas pu tourner à temps. Il accompagne en général des saccades ; voir [Performances](/wiki/Performance). Dans le launcher, les réglages de latence audio *balanced* ou *playback* échangent un peu de retard contre moins de coupures.

## Aucun son

Les navigateurs interdisent à une page de produire du son tant que tu n'as pas cliqué ou appuyé sur une touche dedans. Clique une fois dans le jeu. S'il n'y a toujours rien, vérifie que l'onglet n'est pas muet (clic droit sur l'onglet) et que le navigateur envoie le son au bon périphérique.

## Formats

Le jeu lit les formats audio habituels des beatmaps : MP3, Ogg Vorbis et WAV.
