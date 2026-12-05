# Vie privée

Ce que xc-osu! conserve et traite à ton sujet, dit simplement.

## Traitement strictement nécessaire vs télémétrie facultative

xc-osu! sépare les données indispensables au fonctionnement du service de la télémétrie de performance facultative :

- **Données opérationnelles strictement nécessaires** : identifiants de compte, scores, replays, sessions, journal d’audit de sécurité, protection anti-abus et journaux serveur web à courte durée nécessaires pour fournir les fonctions en ligne et protéger la plateforme.
- **Diagnostics locaux de l’appareil** : vérifications matériel et navigateur affichées dans la page État du launcher (**« Ton appareil — Diagnostics locaux »**). Ils restent strictement sur ton appareil et ne sont jamais transmis ni publiés automatiquement.
- **Télémétrie de performance facultative** : **désactivée par défaut**. Rien n’est envoyé sans ton accord explicite, et la désactiver n’affecte jamais le gameplay, les comptes, les classements, le multijoueur, les téléchargements de beatmaps ni les diagnostics locaux.

## Ton compte

Ton nom d’utilisateur, ton adresse e-mail, une empreinte de ton mot de passe (pas le mot de passe lui-même), ton pays, ton année de naissance, et ce que tu choisis de mettre sur ton profil. Tes scores, tes replays, ta liste d’amis, ton équipe, tes commentaires et tes messages de chat. Si tu actives la double authentification, le secret que ton application d’authentification partage avec le serveur.

Ton année de naissance (l’année seulement) est demandée une fois, avant le chat, les commentaires et les autres fonctions sociales. xc-osu! est réservé aux joueurs de 13 ans ou plus ; avant 16 ans, les messages privés sont limités aux amis. C’est ce que prévoient les règles sur les données des mineurs (RGPD, article 8 ; COPPA).

Ton adresse e-mail n’est pas montrée aux autres joueurs. Elle sert seulement à confirmer ton compte et à envoyer les liens de réinitialisation du mot de passe, par le système d’envoi de courrier du serveur lui-même.

Ces données sont gardées tant que ton compte existe. Elles sont nécessaires pour fournir les fonctions en ligne du jeu (RGPD, article 6.1.b : exécution du service auquel tu t’es inscrit).

## Sessions et journaux du serveur

Quand tu te connectes, le serveur garde une session qui expire au bout de 90 jours au plus, ou dès que tu te déconnectes ou changes ton mot de passe. Tu peux voir tes appareils connectés et déconnecter n’importe lequel dans les [Réglages](/home/account/edit#sessions).

Les événements de sécurité de ton compte (changement de mot de passe ou d’e-mail, double authentification activée ou coupée, sessions fermées, décisions de modération, suppression du compte) sont inscrits dans un journal de sécurité avec l’heure et une forme raccourcie de l’adresse qui a fait la demande. Il est gardé un an, pour enquêter sur les piratages de comptes et pouvoir déclarer une violation de données. Il fait partie de l’export de tes données. Quand un compte est supprimé, l’adresse et le détail de ses entrées sont effacés.

Le serveur web (proxy inverse) enregistre l’adresse IP, le chemin demandé (sans paramètres de requête ni en-tête Referer afin de ne jamais journaliser de jetons), le code HTTP et l’heure, pour diagnostiquer les pannes et contrer les abus. Ces journaux d’accès sont supprimés au bout de 14 jours. Le contenu des requêtes, les mots de passe et les jetons ne sont pas enregistrés.

## Le stockage de ton navigateur et les diagnostics locaux

Les beatmaps, les skins, les réglages et la base locale du jeu sont enregistrés par ton navigateur sur ton appareil (IndexedDB et Origin Private File System). Ils ne sont pas envoyés.

La section **« Ton appareil — Diagnostics locaux »** du launcher lit localement les capacités de ton navigateur (rendu GPU, threads CPU, estimation mémoire, version du navigateur, résolution et fréquence d’écran, WebGL2, SharedArrayBuffer, isolation cross-origin, quota de stockage, durée de démarrage, temps d’image local et diagnostics audio). Afficher ces informations ne les envoie jamais au serveur. Si tu utilises **Copier les diagnostics** ou **Exporter**, tu peux inspecter le texte/JSON nettoyé avant copie ou enregistrement ; identifiants, jetons, informations de compte et URL privées sont exclus.

## Télémétrie de performance facultative

**Désactivée par défaut.** La télémétrie de performance facultative n’est collectée et transmise que si tu l’actives explicitement dans le launcher (**Options → Diagnostics** ou **État → Confidentialité**) ou dans les [Réglages](/home/account/edit#telemetry). Tu peux retirer ton accord à tout moment ; le retrait prend effet immédiatement, stoppe toute transmission active et supprime la file d’attente dans ton navigateur.

**Ce qui est envoyé (uniquement si tu l’actives) :**
- Histogrammes de temps d’image (tranches par thread rendu/update/audio/entrées), timings de saccades, pauses GC et durées de démarrage.
- Nom et version majeure normalisés du navigateur (pas la chaîne User-Agent brute complète), famille d’OS, nom du rendu graphique, nombre de cœurs logiques, estimation mémoire, dimensions/fréquence d’écran et options techniques de rendu du launcher.
- Écran/overlay actif du jeu, messages d’erreur moteur nettoyés et, après un plantage, les dernières lignes du journal du moteur (URLs, e-mails, JWT et jetons sont masqués dans ton navigateur avant l’envoi).

**Jamais envoyé ni associé à la télémétrie :**
- Identifiant de compte, pseudo, adresse e-mail, mot de passe, jetons de session, messages de chat, contenu des beatmaps, état de la batterie, ni rien de ce que tu tapes.
- Identifiant persistant d’appareil ou d’installation : les sessions ne sont pas reliées entre elles.
- Ton adresse IP n’est jamais enregistrée dans les tables de télémétrie. Lors de la réception, le serveur calcule une clé à sens unique éphémère tournant chaque semaine (à partir d’un sel serveur détruit dès la clôture de la fenêtre hebdomadaire) uniquement pour compter des contributeurs distincts sur une fenêtre fixe sans empreinte matérielle persistante.

**Statistiques publiques et benchmarks officiels :**
- Les **benchmarks officiels** de la page État sont des mesures contrôlées publiées par xc softworks sur des machines de test connues, entièrement séparées de la télémétrie communautaire.
- Les **statistiques communautaires publiques** sont strictement agrégées sur des fenêtres hebdomadaires fixes, publiées avec un délai minimum de **24 heures** après clôture, limitées à des catégories matérielles et d’affichage larges, et affichées uniquement si une cohorte atteint **au moins 10 contributeurs distincts** et **au moins 30 sessions qualifiantes** (avec suppression complémentaire contre la différenciation et tailles d’échantillon arrondies par tranches). Les cohortes rares ou trop petites ne sont jamais publiées.
- Les données brutes de télémétrie volontaire restent réservées aux administrateurs autorisés (contrôle côté serveur avec double authentification et journal d’audit) pour le débogage et le suivi des régressions.

**Base légale et transparence :** La télémétrie de performance facultative repose sur ton consentement explicite préalable (RGPD, article 6.1.a et règles ePrivacy applicables aux accès/stockages non essentiels sur le terminal). Fournir un choix clair et des garde-fous techniques fait partie de notre démarche de protection de la vie privée, sans valoir certification juridique formelle.

**Durées de conservation :**
- Télémétrie de performance facultative brute et rapports de diagnostic privés : **30 jours** (suppression automatique programmée côté serveur).
- Sels éphémères hebdomadaires de comptage de contributeurs : détruits automatiquement après la clôture et le délai de publication de la fenêtre.
- Statistiques communautaires agrégées anonymisées : jusqu’à **12 mois**.

## Sauvegardes et limites de suppression

Le serveur effectue des sauvegardes chiffrées quotidiennes de la base de données et des fichiers, conservées **7 jours** puis supprimées automatiquement. Lorsque tu supprimes ton compte ou que la télémétrie expire, les données de la base active sont effacées immédiatement, mais les sauvegardes chiffrées existantes ne peuvent pas être modifiées individuellement ; elles disparaissent automatiquement au bout de 7 jours.

## Les miroirs de beatmaps

Les recherches et les téléchargements de beatmaps sont faits par le serveur de xc-osu! à ta place. Les pochettes et les extraits audio sont chargés directement par ton navigateur auprès des hôtes qui les servent.

Les images que les joueurs mettent dans le texte de leur profil sont récupérées par le serveur de xc-osu!, pas par ton navigateur : celui qui les héberge ne sait pas qui regarde un profil.

## Vérification des mots de passe

Quand tu choisis un mot de passe, le serveur vérifie qu’il ne fait pas partie des mots de passe déjà divulgués, avec le service [Have I Been Pwned](https://haveibeenpwned.com/Passwords). Seuls les 5 premiers caractères d’une empreinte (SHA-1) du mot de passe sont envoyés ; ni le mot de passe, ni son empreinte complète, ni rien sur ton compte.

## Les serveurs officiels d’osu!

xc-osu! n’envoie ni ton compte, ni tes scores, ni ton activité aux serveurs officiels d’osu!.

## Tes droits

Tu peux, à tout moment et sans te justifier :

- **Obtenir une copie de tes données.** Dans les [Réglages](/home/account/edit#data), *Télécharger mes données* te donne tout ce qui est gardé sur ton compte (profil, scores, commentaires, messages, amis…) dans un fichier JSON réutilisable ailleurs.
- **Les corriger.** Ton profil et ton mot de passe se modifient dans les Réglages. Pour changer ton adresse e-mail, demande à kudasaixc (voir plus bas).
- **Supprimer ton compte.** Dans les Réglages, *Supprimer mon compte* efface ton compte, tes scores, replays, captures, amis, conversations privées et les messages que tu as envoyés, immédiatement. Un commentaire qui a reçu des réponses reste en place sous la forme d’une entrée vide « supprimé » pour que la discussion garde son sens. Les sauvegardes chiffrées quotidiennes expirent sous 7 jours.
- **Retirer ton accord de télémétrie** à tout moment dans le launcher ou dans les [Réglages](/home/account/edit#telemetry), avec effet immédiat et sans perte de fonctionnalité.

Pour toute autre demande (une question, une limitation, une demande que tu ne peux pas faire toi-même), envoie un message privé à **kudasaixc**, qui gère xc-osu! (xc softworks). Les demandes reçoivent une réponse sous un mois.

Si tu penses que tes données sont mal traitées, tu peux aussi porter plainte auprès de l’autorité de protection des données. En France, c’est la [CNIL](https://www.cnil.fr/fr/plaintes).
