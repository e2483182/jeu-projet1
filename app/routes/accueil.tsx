import { useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { utilisateurContext } from '../context';
import { BoutonDeconnexion } from '../components/BoutonDeconnexion';
import { extraireIdentifiantLienSpectateur } from '../utils/lienSpectateur';
import type { Route } from './+types/accueil';

export function loader({ context }: Route.LoaderArgs) {
  return {
    utilisateur: context.get(utilisateurContext),
    connexionDisponible: process.env.NODE_ENV !== 'production',
    connexionGithubDisponible: Boolean(
      process.env.GITHUB_CLIENT_ID &&
        process.env.GITHUB_CLIENT_SECRET &&
        process.env.GITHUB_CALLBACK_URL,
    ),
  };
}

export default function Accueil({ loaderData }: Route.ComponentProps) {
  const [utilisateur, setUtilisateur] = useState(loaderData.utilisateur);
  const navigate = useNavigate();

  const [pseudo, setPseudo] = useState('');
  const [erreurConnexion, setErreurConnexion] = useState<string | null>(null);

  const [erreurCreation, setErreurCreation] = useState<string | null>(null);

  const [codeSaisi, setCodeSaisi] = useState('');
  const [erreurJonction, setErreurJonction] = useState<string | null>(null);

  async function seConnecter(evenement: React.FormEvent) {
    evenement.preventDefault();
    setErreurConnexion(null);
    try {
      const reponse = await fetch('/api/dev/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: pseudo }),
      });
      const donnees = await reponse.json();
      if (!reponse.ok) {
        setErreurConnexion(donnees.error ?? 'Connexion impossible');
        return;
      }
      setUtilisateur({ id: donnees.id, username: donnees.username, elo: donnees.elo });
    } catch {
      setErreurConnexion('Le serveur est injoignable. Réessayez dans un instant.');
    }
  }

  async function creerPartie() {
    setErreurCreation(null);
    try {
      const reponse = await fetch('/api/rooms/create', { method: 'POST' });
      const donnees = await reponse.json();
      if (!reponse.ok) {
        setErreurCreation(donnees.error ?? 'Création impossible');
        return;
      }
      navigate(`/partie/${donnees.gameId}`);
    } catch {
      setErreurCreation('Le serveur est injoignable. Réessayez dans un instant.');
    }
  }

  async function rejoindrePartie(evenement: React.FormEvent) {
    evenement.preventDefault();
    setErreurJonction(null);
    try {
      const reponse = await fetch('/api/rooms/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: codeSaisi.trim() }),
      });
      const donnees = await reponse.json();
      if (!reponse.ok) {
        setErreurJonction(donnees.error ?? 'Impossible de rejoindre la partie');
        return;
      }
      navigate(`/partie/${donnees.gameId}`);
    } catch {
      setErreurJonction('Le serveur est injoignable. Réessayez dans un instant.');
    }
  }

  if (!utilisateur) {
    return (
      <main className="conteneur">
        <h1>Échecs en ligne</h1>
        <div className="carte">
          <h2>Connexion</h2>
          {loaderData.connexionDisponible ? (
            <>
              {loaderData.connexionGithubDisponible && (
                <p>
                  <a href="/auth/github">Se connecter avec GitHub</a>
                </p>
              )}
              <p>Mode développement : entrez un nom pour vous identifier.</p>
              <form className="ligne" onSubmit={seConnecter}>
                <input
                  type="text"
                  placeholder="Votre nom"
                  value={pseudo}
                  onChange={(e) => setPseudo(e.target.value)}
                  required
                />
                <button type="submit">Se connecter</button>
              </form>
            </>
          ) : loaderData.connexionGithubDisponible ? (
            <p>
              <a href="/auth/github">Se connecter avec GitHub</a>
            </p>
          ) : (
            <p>
              La connexion GitHub n'est pas configurée. Renseignez les variables
              OAuth dans l'environnement du serveur pour pouvoir jouer.
            </p>
          )}
          {erreurConnexion && <p className="erreur">{erreurConnexion}</p>}
        </div>
        <OuvrirPartieSpectateur />
      </main>
    );
  }

  return (
    <main className="conteneur">
      <h1>Échecs en ligne</h1>
      <p>
        Connecté en tant que <strong>{utilisateur.username}</strong> · Elo : {utilisateur.elo}
        {' · '}
        <Link to="/historique">Historique</Link>
      </p>
      <BoutonDeconnexion />

      <div className="carte">
        <h2>Créer une partie privée</h2>
        <p>Créez une partie et donnez le code reçu à l'adversaire de votre choix.</p>
        <button onClick={creerPartie}>Créer une partie</button>
        {erreurCreation && <p className="erreur">{erreurCreation}</p>}
      </div>

      <div className="carte">
        <h2>Rejoindre une partie</h2>
        <form className="ligne" onSubmit={rejoindrePartie}>
          <input
            type="text"
            placeholder="Code reçu"
            value={codeSaisi}
            onChange={(e) => setCodeSaisi(e.target.value)}
            required
          />
          <button type="submit">Rejoindre</button>
        </form>
        {erreurJonction && <p className="erreur">{erreurJonction}</p>}
      </div>

      <OuvrirPartieSpectateur />
    </main>
  );
}

function OuvrirPartieSpectateur() {
  const navigate = useNavigate();
  const [lien, setLien] = useState('');
  const [erreur, setErreur] = useState<string | null>(null);

  function ouvrirPartie(evenement: React.FormEvent) {
    evenement.preventDefault();
    const gameId = extraireIdentifiantLienSpectateur(lien.trim(), window.location.origin);
    if (!gameId) {
      setErreur('Lien invalide. Collez le lien complet d’une partie de ce site.');
      return;
    }

    setErreur(null);
    navigate(`/partie/${gameId}`);
  }

  return (
    <div className="carte">
      <h2>Regarder une partie</h2>
      <form className="ligne" onSubmit={ouvrirPartie}>
        <input
          type="text"
          placeholder="Lien de la partie"
          value={lien}
          onChange={(evenement) => setLien(evenement.target.value)}
          required
        />
        <button type="submit">Ouvrir en spectateur</button>
      </form>
      {erreur && <p className="erreur">{erreur}</p>}
    </div>
  );
}
