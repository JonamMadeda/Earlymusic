// The public catalogue is the first thing every screen needs, so keep the last
// successful copy on the device. A launch on a weak connection can then paint
// the library immediately instead of sitting on a skeleton until the request
// times out, while the live response still replaces it in the background.
//
// Songs are public data (no account rows), so this cache is safe to share
// across sessions. The TTL only stops a long-abandoned device from showing a
// catalogue that has drifted too far from what the server serves today.
const CATALOGUE_KEY = "lumbo_catalogue_v1";
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const isSongList = (value) =>
  Array.isArray(value) && value.every((song) => song && typeof song === "object" && song.id != null);

export function readCachedSongs() {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(CATALOGUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!isSongList(parsed?.songs)) return [];
    if (typeof parsed.savedAt === "number" && Date.now() - parsed.savedAt > MAX_AGE_MS) {
      window.localStorage.removeItem(CATALOGUE_KEY);
      return [];
    }
    return parsed.songs;
  } catch {
    return [];
  }
}

export function writeCachedSongs(songs) {
  if (typeof window === "undefined" || !isSongList(songs) || songs.length === 0) return;
  try {
    window.localStorage.setItem(
      CATALOGUE_KEY,
      JSON.stringify({ savedAt: Date.now(), songs })
    );
  } catch {
    // A full or disabled localStorage must never break the live catalogue.
  }
}

export function clearCachedSongs() {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(CATALOGUE_KEY);
  } catch {}
}
