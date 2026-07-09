// Local, offline leaderboard. Stores top scores with the player's name and the
// webcam freeze-frame taken at game over. Persists across reloads for the whole
// event day. Press R (handled in main.js) to clear between sessions.

const KEY = "flappy-face-board-v1";
const MAX = 10;

export function load() {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function save(list) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch (e) {
    // Photos are big; if we ever blow the quota, drop the oldest photos.
    const trimmed = list.map((e, i) => (i < 5 ? e : { ...e, photo: null }));
    try { localStorage.setItem(KEY, JSON.stringify(trimmed)); } catch {}
  }
}

// Insert a run, keep top MAX by score. Returns { list, rank } where rank is the
// 1-based position of the new entry, or -1 if it didn't make the board.
export function submit({ name, score, photo }) {
  const list = load();
  const entry = { name: name || "PLAYER", score, photo, ts: Date.now() };
  list.push(entry);
  list.sort((a, b) => b.score - a.score || a.ts - b.ts);
  const rank = list.indexOf(entry) + 1;
  const top = list.slice(0, MAX);
  save(top);
  return { list: top, rank: rank <= MAX ? rank : -1 };
}

export function clear() {
  try { localStorage.removeItem(KEY); } catch {}
}
