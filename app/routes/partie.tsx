import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Chess } from 'chess.js';
import { io } from 'socket.io-client';

import { utilisateurContext } from '../context';
import { Echiquier } from '../components/Echiquier';
import { BoutonDeconnexion } from '../components/BoutonDeconnexion';
import type { Route } from './+types/partie';

const LIBELLES_FIN: Record<string, string> = {
  WHITE_WON: 'Les Blancs ont gagné',
  BLACK_WON: 'Les Noirs ont gagné',
  DRAW: 'Partie nulle',
};

const LIBELLES_RAISON: Record<string, string> = {
  CHECKMATE: 'échec et mat',
  STALEMATE: 'pat',
  DRAW_RULE: 'nulle',
  RESIGNATION: 'abandon',
  DISCONNECTION: 'abandon',
  TIMEOUT: 'temps écoulé',
};

interface Classement {
  username: string | null;
  before: number | null;
  after: number | null;
}

interface EtatPartie {
  gameId: string;
  status: string;
  endReason: string | null;
  code: string | null;
  fen: string;
  moves: string[];
  whitePlayerId: string | null;
  blackPlayerId: string | null;
  clock: { whiteMs: number; blackMs: number; running: 'white' | 'black' | null };
  clockReceivedAt?: number;
  ratings: {
    white: Classement;
    black: Classement;
  };
}

function ligneClassement(etiquette: string, cote: Classement) {
  const nom = cote.username ?? etiquette;
  if (cote.before == null || cote.after == null) return `${etiquette} · ${nom}`;
  const delta = cote.after - cote.before;
  const signe = delta < 0 ? `perte de ${Math.abs(delta)}` : delta > 0 ? `+${delta}` : '0';
  return `${etiquette} · ${nom} · ${cote.before} → ${cote.after} (${signe})`;
}

interface EtatPresence {
  online: boolean;
  reconnectDeadline: number | null;
}

function fusionnerEtatPartie(precedent: EtatPartie | null, suivant: EtatPartie): EtatPartie {
  if (precedent?.gameId === suivant.gameId &&
    (precedent.moves.length > suivant.moves.length ||
      (precedent.status !== 'WAITING' && suivant.status === 'WAITING') ||
      (precedent.status !== 'WAITING' && precedent.status !== 'IN_PROGRESS' &&
        suivant.status === 'IN_PROGRESS'))) {
    return precedent;
  }
  return { ...suivant, clockReceivedAt: Date.now() };
}

function formaterTemps(milliseconds: number) {
  const secondes = Math.ceil(Math.max(0, milliseconds) / 1000);
  return `${Math.floor(secondes / 60)}:${String(secondes % 60).padStart(2, '0')}`;
}

export function loader({ context }: Route.LoaderArgs) {
  return { utilisateur: context.get(utilisateurContext) };
}

export default function Partie({ loaderData, params }: Route.ComponentProps) {
  const { utilisateur } = loaderData;
  const gameId = params.id;

  const [partie, setPartie] = useState<EtatPartie | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [erreurCoup, setErreurCoup] = useState<string | null>(null);
  const [erreurAbandon, setErreurAbandon] = useState<string | null>(null);
  const [abandonEnCours, setAbandonEnCours] = useState(false);
  const [erreurConnexion, setErreurConnexion] = useState<string | null>(null);
  const [copieLienConfirmee, setCopieLienConfirmee] = useState(false);
  const [erreurCopieLien, setErreurCopieLien] = useState<string | null>(null);
  const [presence, setPresence] = useState<Record<string, EtatPresence>>({});
  const [nombreSpectateurs, setNombreSpectateurs] = useState(0);
  const [horloge, setHorloge] = useState(Date.now());

  useEffect(() => {
    let actif = true;

    async function chargerPartie() {
      try {
        const reponse = await fetch(`/api/games/${gameId}`, { cache: 'no-store' });
        const donnees = await reponse.json();
        if (!actif) return;
        if (!reponse.ok) {
          setErreur(donnees.error ?? 'Partie introuvable');
          return;
        }
        setErreur(null);
        setPartie((precedent) => fusionnerEtatPartie(precedent, donnees));
      } catch {
        if (actif) setErreur('Le serveur est injoignable. Réessayez dans un instant.');
      }
    }

    setPartie(null);
    setPresence({});
    void chargerPartie();

    const socket = io();
    socket.on('connect', () => {
      if (!actif) return;
      setErreurConnexion(null);
      socket.emit('partie:rejoindre', gameId, (resultat: { error?: string }) => {
        if (actif && resultat.error) setErreur(resultat.error);
      });
    });
    socket.on('connect_error', (erreurSocket: Error) => {
      if (!actif) return;
      setErreurConnexion(erreurSocket.message === 'Non authentifié'
        ? 'Veuillez vous connecter pour suivre cette partie en direct.'
        : 'Connexion au serveur en cours…');
    });
    socket.on('disconnect', () => {
      if (actif) setErreurConnexion('Connexion au serveur interrompue. Reconnexion…');
    });
    socket.on('partie:etat', (donnees: EtatPartie) => {
      if (!actif) return;
      setPartie((precedent) => fusionnerEtatPartie(precedent, donnees));
    });
    socket.on('partie:spectateurs', (donnees: { count: number }) => {
      if (actif) setNombreSpectateurs(donnees.count);
    });
    socket.on('partie:presence', (donnees: {
      playerId: string;
      online: boolean;
      reconnectDeadline: number | null;
      remainingMs: number | null;
    }) => {
      if (!actif) return;
      setPresence((precedent) => ({
        ...precedent,
        [donnees.playerId]: {
          online: donnees.online,
          reconnectDeadline: donnees.remainingMs === null
            ? donnees.reconnectDeadline
            : Date.now() + donnees.remainingMs,
        },
      }));
    });

    const horlogeIntervalle = setInterval(() => setHorloge(Date.now()), 1000);
    return () => {
      actif = false;
      socket.disconnect();
      clearInterval(horlogeIntervalle);
    };
  }, [gameId]);

  async function jouerCoup(from: string, to: string, promotion?: string) {
    setErreurCoup(null);
    try {
      const reponse = await fetch(`/api/games/${gameId}/moves`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to, promotion, expectedFen: partie?.fen }),
      });
      const donnees = await reponse.json();
      if (!reponse.ok) {
        setErreurCoup(donnees.error ?? 'Coup refusé');
        return;
      }

      setPartie((precedent) => {
        if (!precedent || precedent.gameId !== gameId ||
          precedent.moves.length > donnees.moves.length ||
          (precedent.status !== 'IN_PROGRESS' && precedent.status !== 'WAITING' &&
            donnees.status === 'IN_PROGRESS')) {
          return precedent;
        }
        return {
          ...precedent,
          fen: donnees.fen,
          moves: donnees.moves,
          status: donnees.status,
          endReason: donnees.endReason,
          ratings: donnees.ratings ?? precedent.ratings,
          clock: donnees.clock,
          clockReceivedAt: Date.now(),
        };
      });
    } catch {
      setErreurCoup('Le serveur est injoignable. Réessayez dans un instant.');
    }
  }

  async function abandonner() {
    setErreurAbandon(null);
    setAbandonEnCours(true);
    try {
      const reponse = await fetch(`/api/games/${gameId}/resign`, { method: 'POST' });
      const donnees = await reponse.json();
      if (!reponse.ok) {
        setErreurAbandon(donnees.error ?? "Impossible d'abandonner");
        return;
      }
      setPartie((precedent) => fusionnerEtatPartie(precedent, {
        ...donnees,
        code: donnees.code ?? precedent?.code ?? null,
      }));
    } catch {
      setErreurAbandon('Le serveur est injoignable. Réessayez dans un instant.');
    } finally {
      setAbandonEnCours(false);
    }
  }

  async function copierLienSpectateur() {
    setErreurCopieLien(null);
    setCopieLienConfirmee(false);
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/partie/${gameId}`);
      setCopieLienConfirmee(true);
    } catch {
      setErreurCopieLien('Impossible de copier le lien. Vérifiez les permissions du navigateur.');
    }
  }

  if (erreur) {
    return (
      <main className="conteneur">
        {utilisateur && <BoutonDeconnexion />}
        <p className="erreur">{erreur}</p>
      </main>
    );
  }

  if (!partie) {
    return (
      <main className="conteneur">
        {utilisateur && <BoutonDeconnexion />}
        <p>Chargement de la partie…</p>
      </main>
    );
  }

  const couleurJoueur: 'w' | 'b' | null =
    utilisateur?.id === partie.whitePlayerId ? 'w' : utilisateur?.id === partie.blackPlayerId ? 'b' : null;

  const enAttenteAdversaire = !partie.whitePlayerId || !partie.blackPlayerId;
  const partieTerminee = partie.status !== 'IN_PROGRESS' && partie.status !== 'WAITING';
  const trait = new Chess(partie.fen).turn();
  const autoriseJouer = !enAttenteAdversaire && !partieTerminee && couleurJoueur === trait;
  const idAdversaire = utilisateur?.id === partie.whitePlayerId
    ? partie.blackPlayerId
    : partie.whitePlayerId;
  const etatAdversaire = idAdversaire ? presence[idAdversaire] : undefined;
  const nomAdversaire = utilisateur?.id === partie.whitePlayerId
    ? partie.ratings.black.username
    : partie.ratings.white.username;
  const secondesRestantes = etatAdversaire?.reconnectDeadline
    ? Math.max(0, Math.ceil((etatAdversaire.reconnectDeadline - horloge) / 1000))
    : null;
  const ecoule = Math.max(0, horloge - (partie.clockReceivedAt ?? horloge));
  const tempsBlancs = partie.clock.whiteMs - (partie.clock.running === 'white' ? ecoule : 0);
  const tempsNoirs = partie.clock.blackMs - (partie.clock.running === 'black' ? ecoule : 0);

  return (
    <main className="conteneur">
      <h1>Partie</h1>
      {utilisateur && <BoutonDeconnexion />}
      {!enAttenteAdversaire && (
        <p aria-live="off">
          Pendule : Blancs : {formaterTemps(tempsBlancs)} · Noirs : {formaterTemps(tempsNoirs)}
        </p>
      )}

      {partie.status !== 'WAITING' && (
        <div className="carte">
          <button type="button" className="secondaire" onClick={copierLienSpectateur}>
            Copier le lien spectateur
          </button>
          {copieLienConfirmee && <p role="status">Lien copié.</p>}
          {erreurCopieLien && <p className="erreur" role="alert">{erreurCopieLien}</p>}
        </div>
      )}

      <p aria-live="polite">
        Spectateurs : {nombreSpectateurs}
      </p>
      {couleurJoueur === null && <p className="carte">Mode spectateur : vous suivez la partie sans pouvoir jouer.</p>}

      {enAttenteAdversaire && (
        <div className="carte">
          <p>En attente d'un adversaire…</p>
          {partie.code && (
            <p>
              Partagez ce code : <span className="code-partie">{partie.code}</span>
            </p>
          )}
        </div>
      )}

      {partieTerminee && (
        <div className="carte">
          <h2>{LIBELLES_FIN[partie.status] ?? partie.status}</h2>
          {partie.endReason && <p>Raison : {LIBELLES_RAISON[partie.endReason] ?? partie.endReason}</p>}
          <ul className="classements">
            <li>{ligneClassement('Blancs', partie.ratings.white)}</li>
            <li>{ligneClassement('Noirs', partie.ratings.black)}</li>
          </ul>
          <p><Link to="/historique">Voir l'historique</Link></p>
        </div>
      )}

      {!enAttenteAdversaire && !partieTerminee && (
        <p>{autoriseJouer ? "C'est votre tour." : "En attente du coup de l'adversaire…"}</p>
      )}
      {!enAttenteAdversaire && !partieTerminee && idAdversaire && (
        <p aria-live="polite">
          {nomAdversaire ?? "L'adversaire"} :{' '}
          {etatAdversaire?.online
            ? 'en ligne'
            : secondesRestantes !== null
              ? `hors ligne : il lui reste ${secondesRestantes} s pour revenir, sinon vous gagnez par abandon`
              : 'hors ligne'}
        </p>
      )}
      {erreurConnexion && <p aria-live="polite">{erreurConnexion}</p>}

      <Echiquier
        fen={partie.fen}
        couleurJoueur={couleurJoueur}
        autoriseJouer={autoriseJouer}
        onJouerCoup={jouerCoup}
      />

      {!enAttenteAdversaire && !partieTerminee && couleurJoueur && (
        <p>
          <button type="button" className="danger" onClick={abandonner} disabled={abandonEnCours}>
            {abandonEnCours ? 'Abandon…' : 'Abandonner'}
          </button>
        </p>
      )}
      {erreurAbandon && <p className="erreur">{erreurAbandon}</p>}

      {erreurCoup && <p className="erreur">{erreurCoup}</p>}

      <p>Coups joués : {partie.moves.length === 0 ? 'aucun' : partie.moves.join(' ')}</p>
    </main>
  );
}
