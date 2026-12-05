/**
 * Remote storage sync — loads all server data into the in-memory cache on startup.
 * Individual writes are handled directly by storage.js via putSyncData.
 */

export { refreshSyncCache as loadAll } from './storage.js';

/**
 * Save a key to the server.
 * Now a no-op — storage.js write functions call putSyncData directly.
 * Kept for backward compatibility with syncInBackground.
 */
export async function save(_syncKey) {
}
