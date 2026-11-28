import { randomUUID } from "node:crypto";
import type { LockEntry } from "./types";

/**
 * In-memory atomic distributed lock manager simulating Redis:
 *   Acquire -> SET lock:vehicle:<id> <ownerToken> NX PX <ttlMs>
 *   Release -> Lua compare-and-delete (only lock owner can release)
 *
 * Strictly synchronous check-and-set eliminates TOCTOU race conditions.
 */
export class AtomicLockManager {
  private readonly locks = new Map<string, LockEntry>();

  public acquire(resourceKey: string, ttlMs: number): string | null {
    const now = Date.now();
    const existing = this.locks.get(resourceKey);

    if (existing && existing.expiresAt > now) {
      return null;
    }

    const ownerToken = randomUUID();
    this.locks.set(resourceKey, {
      ownerToken,
      expiresAt: now + ttlMs,
    });

    return ownerToken;
  }

  public release(resourceKey: string, ownerToken: string): boolean {
    const existing = this.locks.get(resourceKey);
    if (!existing || existing.ownerToken !== ownerToken) {
      return false;
    }

    this.locks.delete(resourceKey);
    return true;
  }
}
