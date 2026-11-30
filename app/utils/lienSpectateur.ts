const FORMAT_IDENTIFIANT_PARTIE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function extraireIdentifiantLienSpectateur(lien: string, origine: string): string | null {
  try {
    const url = new URL(lien);
    if (url.origin !== origine || url.search || url.hash) return null;

    const correspondance = /^\/partie\/([^/]+)\/?$/.exec(url.pathname);
    const identifiant = correspondance?.[1];
    return identifiant && FORMAT_IDENTIFIANT_PARTIE.test(identifiant) ? identifiant : null;
  } catch {
    return null;
  }
}
