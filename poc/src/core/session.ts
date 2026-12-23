/** Holds the signed-in editor user for the toolbar account menu. */
import type { User } from './types.ts';

let user: User | null = null;
const listeners = new Set<(u: User | null) => void>();

export function currentUser(): User | null {
  return user;
}

export function setCurrentUser(next: User | null): void {
  user = next;
  listeners.forEach((fn) => fn(next));
}

export function onCurrentUser(fn: (u: User | null) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
