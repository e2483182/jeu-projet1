import { useEffect, useState } from 'react';
import { Link } from 'react-router';

import { utilisateurContext } from '../context';
import { BoutonDeconnexion } from '../components/BoutonDeconnexion';
import type { Route } from './+types/historique';

const LIBELLES_RESULTAT: Record<string, string> = {
  victoire: 'Victoire',
  defaite: 'Défaite',
  nulle: 'Nulle',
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

interface PartieHistorique {
  gameId: string;
  endReason: string | null;
  resultat: string;
  ratings: { white: Classement; black: Classement };
}

function ligneClassement(cote: Classement) {
  const nom = cote.username ?? 'Joueur';
  if (cote.before == null || cote.after == null) return nom;
  const delta = cote.after - cote.before;
  const signe = delta < 0 ? `perte de ${Math.abs(delta)}` : delta > 0 ? `+${delta}` : '0';
  return `${nom} · ${cote.before} → ${cote.after} (${signe})`;
}

export function loader({ context }: Route.LoaderArgs) {
  return { utilisateur: context.get(utilisateurContext) };
}

export default function Historique({ loaderData }: Route.ComponentProps) {
  const { utilisateur } = loaderData;
  const [parties, setParties] = useState<PartieHistorique[] | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);

  useEffect(() => {
    if (!utilisateur) return;
    let actif = true;

    async function charger() {
      try {
        const reponse = await fetch('/api/me/history', { cache: 'no-store' });
        const donnees = await reponse.json();
        if (!actif) return;
        if (!reponse.ok) {
          setErreur(donnees.error ?? 'Historique indisponible');
          return;
        }
        setParties(donnees);
      } catch {
        if (actif) setErreur('Le serveur est injoignable. Réessayez dans un instant.');
      }
    }

    void charger();
    return () => {
      actif = false;
    };
  }, [utilisateur]);

  if (!utilisateur) {
    return (
      <main className="conteneur">
        <p className="erreur">Vous devez être connecté pour voir votre historique.</p>
        <p><Link to="/">Retour à l'accueil</Link></p>
      </main>
    );
  }

  return (
    <main className="conteneur">
      <h1>Historique</h1>
      <BoutonDeconnexion />
      <p><Link to="/">Retour à l'accueil</Link></p>
      {erreur && <p className="erreur">{erreur}</p>}
      {parties === null && !erreur && <p>Chargement de l'historique…</p>}
      {parties?.length === 0 && <p>Aucune partie terminée pour le moment.</p>}
      {parties && parties.length > 0 && (
        <ul className="liste-historique">
          {parties.map((partie) => (
            <li key={partie.gameId} className="carte">
              <p>
                <strong>{LIBELLES_RESULTAT[partie.resultat] ?? partie.resultat}</strong>
                {partie.endReason ? ` · ${LIBELLES_RAISON[partie.endReason] ?? partie.endReason}` : ''}
              </p>
              <p>Blancs · {ligneClassement(partie.ratings.white)}</p>
              <p>Noirs · {ligneClassement(partie.ratings.black)}</p>
              <p><Link to={`/partie/${partie.gameId}`}>Revoir la partie</Link></p>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
