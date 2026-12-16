// Die Registrierung und das Portal müssen immer denselben Rückruf verwenden.
// Eingehende Host- und Forwarded-Header sind keine Konfigurationsquelle.
export function publicOrigin(env = process.env) {
  const invalid = () =>
    new Error("PUBLIC_ORIGIN als externe HTTPS-Adresse ohne Pfad angeben");
  const raw = env.PUBLIC_ORIGIN;
  if (typeof raw !== "string" || !/^https:\/\/[^/?#\\\s@]+\/?$/i.test(raw))
    throw invalid();
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw invalid();
  }
  if (
    /^(?:.*\.)?localhost\.?$|^127\.|^0\.0\.0\.0$|^\[::1?\]$/i.test(url.hostname)
  )
    throw invalid();
  return url.origin;
}
