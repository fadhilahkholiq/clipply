/**
 * @fileoverview IndexedDB chunked recording storage (`clipply_recordings` DB, `chunks` store).
 * Buffers 1-second MediaRecorder Blobs out of main JS heap and purges orphaned sessions on boot.
 */

const DB_NAME = 'clipply_recordings';
const DB_VERSION = 1;
const STORE_NAME = 'chunks';
const SESSION_INDEX = 'bySession';

/** 400 MB soft threshold to warn users on low-RAM devices (architecture.md §4.4) */
export const RECORDING_SIZE_WARNING_BYTES = 400 * 1024 * 1024;

export class ChunkStorage {
  constructor() {
    /** @type {Promise<IDBDatabase> | null} */
    this.dbPromise = null;
  }

  /**
   * Open (and upgrade if needed) the IndexedDB database.
   * @returns {Promise<IDBDatabase>}
   */
  open() {
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB is unavailable in this browser.'));
        return;
      }

      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, {
            keyPath: ['sessionId', 'sequenceIndex'],
          });
          store.createIndex(SESSION_INDEX, 'sessionId', { unique: false });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => {
        this.dbPromise = null;
        reject(request.error ?? new Error('Failed to open IndexedDB chunk storage.'));
      };
    });

    return this.dbPromise;
  }

  /**
   * Persist a single recording chunk Blob for a session.
   * @param {string} sessionId
   * @param {number} sequenceIndex
   * @param {Blob} blob
   * @returns {Promise<void>}
   */
  async saveChunk(sessionId, sequenceIndex, blob) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put({
        sessionId,
        sequenceIndex,
        blob,
        size: blob.size,
        createdAt: Date.now(),
      });

      const formatStorageError = (rawErr) => {
        if (rawErr?.name === 'QuotaExceededError') {
          const quotaErr = new Error(
            'Local browser storage (IndexedDB) quota exceeded. Recording stopped to protect captured footage.'
          );
          quotaErr.name = 'QuotaExceededError';
          return quotaErr;
        }
        return rawErr instanceof Error ? rawErr : new Error('Failed to write recording chunk.');
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(formatStorageError(tx.error ?? req.error));
      tx.onabort = () => reject(formatStorageError(tx.error ?? req.error));
    });
  }

  /**
   * Assemble all stored chunks for a session in sequence order into one Blob.
   * @param {string} sessionId
   * @param {string} mimeType
   * @returns {Promise<{ blob: Blob, totalBytes: number, chunkCount: number }>}
   */
  async assembleSessionBlob(sessionId, mimeType) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const index = store.index(SESSION_INDEX);
      const req = index.getAll(IDBKeyRange.only(sessionId));

      req.onsuccess = () => {
        const records = Array.isArray(req.result) ? req.result : [];
        records.sort((a, b) => a.sequenceIndex - b.sequenceIndex);

        /** @type {Blob[]} */
        const blobs = [];
        let totalBytes = 0;
        for (const rec of records) {
          if (rec?.blob instanceof Blob) {
            blobs.push(rec.blob);
            totalBytes += rec.blob.size;
          }
        }

        const masterBlob = new Blob(blobs, { type: mimeType || 'video/webm' });
        resolve({
          blob: masterBlob,
          totalBytes,
          chunkCount: blobs.length,
        });
      };

      req.onerror = () => {
        reject(req.error ?? new Error('Failed to assemble recording chunks.'));
      };
    });
  }

  /**
   * Delete all chunks belonging to a specific session.
   * @param {string} sessionId
   * @returns {Promise<void>}
   */
  async deleteSession(sessionId) {
    if (!sessionId) return;
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const index = store.index(SESSION_INDEX);
      const cursorReq = index.openCursor(IDBKeyRange.only(sessionId));

      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to delete recording session.'));
    });
  }

  /**
   * Purge all orphaned recording chunks on startup (keeping optional sessionId).
   * @param {string | null} [keepSessionId=null]
   * @returns {Promise<number>} Number of purged chunks
   */
  async purgeOrphanedSessions(keepSessionId = null) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      let deletedCount = 0;
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const cursorReq = store.openCursor();

      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          const val = cursor.value;
          if (!keepSessionId || val?.sessionId !== keepSessionId) {
            cursor.delete();
            deletedCount += 1;
          }
          cursor.continue();
        }
      };

      tx.oncomplete = () => resolve(deletedCount);
      tx.onerror = () => reject(tx.error ?? new Error('Failed to purge orphaned sessions.'));
    });
  }
}
