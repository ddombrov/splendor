import { useSyncExternalStore } from 'react';
import { rememberName, rememberName2, savedName, savedName2 } from '../net/api.js';
import { loadHistory, mergeProfiles, saveHistory } from './history.js';

/*
 * The signed-in account, through Sign in with Google. Signed in, the profile (names, match history) lives on the
 * server too, so it follows the player to other devices; the device keeps a copy and the two are merged whenever
 * they meet. Signed out, the player is a guest: the profile is kept on this device and, once there is something to
 * keep, under a guest account on the server with a name such as guest12345, so the guest is on the leaderboard.
 * Signing in moves the guest's games into the Google account.
 */
export const GOOGLE_CLIENT_ID = '38629963094-q90q56pl60vasl1a4d2mnqt7jsrlk860.apps.googleusercontent.com';
const listeners = new Set();
const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
/** One value kept in localStorage that the page can watch. */
function stored(key) {
  let value;
  try { value = JSON.parse(localStorage.getItem(key)); } catch { value = null; }
  return {
    get: () => value,
    set: (v) => {
      value = v;
      try { if (v) localStorage.setItem(key, JSON.stringify(v)); else localStorage.removeItem(key); } catch { /* storage is blocked */ }
      listeners.forEach((fn) => fn());
    },
  };
}
const accountStore = stored('sd:account');
const guestStore = stored('sd:guest'); // { token, guest }
export const useAccount = () => useSyncExternalStore(subscribe, accountStore.get);
export const useGuest = () => useSyncExternalStore(subscribe, guestStore.get);
/** The session this browser plays under: the Google account's, or else the guest's. */
export const sessionToken = () => accountStore.get()?.token ?? guestStore.get()?.token ?? null;

const localProfile = () => ({ names: [savedName(), savedName2()], history: loadHistory() });
const applyProfile = (profile) => {
  const merged = mergeProfiles(profile, localProfile());
  if (merged.names[0]) rememberName(merged.names[0]);
  if (merged.names[1]) rememberName2(merged.names[1]);
  saveHistory(merged.history);
  listeners.forEach((fn) => fn());
};

async function call(method, path, body) {
  const token = sessionToken();
  const res = await fetch(`/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error?.message || 'The server could not be reached.'), { status: res.status });
  return data;
}

/** Signs in with the ID token Google's button gives; this device's guest profile and guest account move into the account. */
export async function signIn(credential) {
  const data = await call('POST', '/auth/google', { credential, profile: localProfile(), guest: guestStore.get()?.token });
  guestStore.set(null);
  accountStore.set({ token: data.token, name: data.account.name, email: data.account.email, movedFrom: data.movedFrom });
  applyProfile(data.profile);
  // With no name anywhere yet, the player goes by their Google first name; it reaches the account on the next sync.
  if (!savedName() && data.account.name) { rememberName(data.account.name.split(' ')[0].slice(0, 20)); syncProfile(); }
}

/** A guest's account on the server, made the first time it is needed; this device's profile goes into it. */
let making = null;
export function ensureGuest() {
  if (accountStore.get() || guestStore.get()) return Promise.resolve();
  making ??= call('POST', '/auth/guest', { profile: localProfile() })
    .then((data) => { if (!accountStore.get()) { guestStore.set({ token: data.token, guest: data.account.guest }); applyProfile(data.profile); } })
    .catch(() => { /* offline: tried again next time */ })
    .finally(() => { making = null; });
  return making;
}

/**
 * Sends this device's profile and takes back the merged one. A guest with games to keep gets a guest account first.
 * Offline it does nothing.
 */
export async function syncProfile() {
  if (!accountStore.get() && !guestStore.get()) { if (loadHistory().length) await ensureGuest(); return; }
  const store = accountStore.get() ? accountStore : guestStore;
  try {
    const data = await call('PUT', '/me/profile', { profile: localProfile() });
    applyProfile(data.profile);
  } catch (e) {
    if (e.status === 401) store.set(null); // the session ended elsewhere: a player becomes a guest, a guest gets a new account
  }
}

/**
 * Signs out. The games stay with the account, so this device starts again as a new guest with no games; the
 * names are kept.
 */
export async function signOut() {
  try { await call('POST', '/auth/logout', {}); } catch { /* signing out locally is enough */ }
  accountStore.set(null);
  saveHistory([]);
}
