import { useSyncExternalStore } from 'react';
import { rememberName, rememberName2, savedName, savedName2 } from '../net/api.js';
import { loadHistory, mergeProfiles, saveHistory } from './history.js';

/*
 * The signed-in account, through Sign in with Google. Signed out, the player is a guest and everything stays on
 * this device. Signed in, the profile (names, match history) lives on the server too, so it follows the player
 * to other devices; the device keeps a copy and the two are merged whenever they meet.
 */
export const GOOGLE_CLIENT_ID = '38629963094-q90q56pl60vasl1a4d2mnqt7jsrlk860.apps.googleusercontent.com';
const KEY = 'sd:account';
const listeners = new Set();
const read = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
let current = read();
const set = (v) => {
  current = v;
  try { if (v) localStorage.setItem(KEY, JSON.stringify(v)); else localStorage.removeItem(KEY); } catch { /* storage is blocked */ }
  listeners.forEach((fn) => fn());
};
export const useAccount = () => useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn); }, () => current);

const localProfile = () => ({ names: [savedName(), savedName2()], history: loadHistory() });
const applyProfile = (profile) => {
  const merged = mergeProfiles(profile, localProfile());
  if (merged.names[0]) rememberName(merged.names[0]);
  if (merged.names[1]) rememberName2(merged.names[1]);
  saveHistory(merged.history);
  listeners.forEach((fn) => fn());
};

async function call(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(current?.token && { authorization: `Bearer ${current.token}` }) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error?.message || 'The server could not be reached.'), { status: res.status });
  return data;
}

/** Signs in with the ID token Google's button gives; this device's guest profile is moved into the account. */
export async function signIn(credential) {
  const data = await call('POST', '/auth/google', { credential, profile: localProfile() });
  set({ token: data.token, name: data.account.name, email: data.account.email });
  applyProfile(data.profile);
  // With no name anywhere yet, the player goes by their Google first name; it reaches the account on the next sync.
  if (!savedName() && data.account.name) { rememberName(data.account.name.split(' ')[0].slice(0, 20)); syncProfile(); }
}

/** Sends this device's profile and takes back the merged one. Signed out, or offline, it does nothing. */
export async function syncProfile() {
  if (!current) return;
  try {
    const data = await call('PUT', '/me/profile', { profile: localProfile() });
    applyProfile(data.profile);
  } catch (e) {
    if (e.status === 401) set(null); // the session ended elsewhere; the player is a guest again
  }
}

/** Signs out. The profile stays on this device, as a guest's. */
export async function signOut() {
  try { await call('POST', '/auth/logout', {}); } catch { /* signing out locally is enough */ }
  set(null);
}
