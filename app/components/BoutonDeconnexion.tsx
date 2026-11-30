import { useState } from 'react';

export function BoutonDeconnexion() {
  const [erreur, setErreur] = useState<string | null>(null);
  const [enCours, setEnCours] = useState(false);

  async function seDeconnecter() {
    setErreur(null);
    setEnCours(true);
    try {
      const reponse = await fetch('/api/logout', { method: 'POST' });
      if (!reponse.ok) {
        setErreur('La déconnexion a échoué. Réessayez.');
        return;
      }
      window.location.assign('/');
    } catch {
      setErreur('Le serveur est injoignable. Réessayez dans un instant.');
    } finally {
      setEnCours(false);
    }
  }

  return (
    <div>
      <button type="button" className="secondaire" onClick={seDeconnecter} disabled={enCours}>
        {enCours ? 'Déconnexion…' : 'Se déconnecter'}
      </button>
      {erreur && <p className="erreur" role="alert">{erreur}</p>}
    </div>
  );
}
