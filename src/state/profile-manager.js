/**
 * @fileoverview Named Brand Profiles / Studio Presets persisted in `clipply_profiles_v1`
 * with strict schema validation and prototype-safe JSON export/import.
 */

import { extractPersistablePreferences, sanitizePreferences } from './store.js';

export const PROFILES_STORAGE_KEY = 'clipply_profiles_v1';
const MAX_PROFILES = 24;
const MAX_IMPORT_JSON_BYTES = 256 * 1024;
const RECOGNIZED_PREF_KEYS = ['aspectRatio', 'resolution', 'fps', 'background', 'mockup', 'webcam', 'audio', 'watermark'];

/**
 * @typedef {Object} BrandProfile
 * @property {string} id
 * @property {string} name
 * @property {number} updatedAt
 * @property {import('./store.js').StudioPreferences} prefs
 */

/**
 * Sanitize a profile display name into a bounded plain-text string.
 * @param {unknown} rawName
 * @returns {string}
 */
function sanitizeProfileName(rawName) {
  if (typeof rawName !== 'string') return '';
  // Strip control characters cleanly
  return rawName.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40);
}

/**
 * Verify a candidate object is a plain non-array record with safe keys.
 * @param {unknown} val
 * @returns {val is Record<string, any>}
 */
function isSafePlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  if (
    Object.prototype.hasOwnProperty.call(val, '__proto__') ||
    Object.prototype.hasOwnProperty.call(val, 'constructor') ||
    Object.prototype.hasOwnProperty.call(val, 'prototype')
  ) {
    return false;
  }
  return true;
}

/**
 * Validate and normalize a single raw profile record; throws on invalid schema when strict.
 * @param {unknown} raw
 * @param {boolean} [strict=false]
 * @returns {BrandProfile | null}
 */
function validateProfileRecord(raw, strict = false) {
  if (!isSafePlainObject(raw)) {
    if (strict) throw new Error('Profile entry must be a JSON object.');
    return null;
  }
  const cleanName = sanitizeProfileName(raw.name);
  if (!cleanName) {
    if (strict) throw new Error('Profile is missing a valid "name" string.');
    return null;
  }
  if (!isSafePlainObject(raw.prefs)) {
    if (strict) throw new Error(`Profile "${cleanName}" is missing a valid "prefs" object.`);
    return null;
  }

  const hasKnownKey = RECOGNIZED_PREF_KEYS.some((k) => Object.prototype.hasOwnProperty.call(raw.prefs, k));
  if (!hasKnownKey) {
    if (strict) {
      throw new Error(`Profile "${cleanName}" does not contain any recognized Clipply settings.`);
    }
    return null;
  }

  const rawId = typeof raw.id === 'string' ? raw.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) : '';
  const id = rawId || `prof_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  return {
    id,
    name: cleanName,
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now(),
    prefs: sanitizePreferences(raw.prefs),
  };
}

/**
 * Load all valid saved Brand Profiles from localStorage.
 * @returns {BrandProfile[]}
 */
export function loadProfiles() {
  try {
    const rawText = window.localStorage.getItem(PROFILES_STORAGE_KEY);
    if (!rawText) return [];
    const parsed = JSON.parse(rawText);
    if (!Array.isArray(parsed)) return [];
    /** @type {BrandProfile[]} */
    const out = [];
    for (const item of parsed) {
      const valid = validateProfileRecord(item, false);
      if (valid) out.push(valid);
      if (out.length >= MAX_PROFILES) break;
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Persist profiles list cleanly to localStorage.
 * @param {readonly BrandProfile[]} profiles
 */
function saveProfilesList(profiles) {
  try {
    window.localStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(profiles.slice(0, MAX_PROFILES)));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Save or overwrite a named Brand Profile from the active studio state.
 * @param {string} name
 * @param {import('./store.js').AppState | import('./store.js').StudioPreferences} stateOrPrefs
 * @returns {{ profile: BrandProfile, profiles: BrandProfile[] }}
 */
export function saveBrandProfile(name, stateOrPrefs) {
  const cleanName = sanitizeProfileName(name);
  if (!cleanName) {
    throw new Error('Enter a profile name before saving.');
  }

  const prefs = sanitizePreferences(extractPersistablePreferences(stateOrPrefs));
  const current = loadProfiles();
  const existingIdx = current.findIndex((p) => p.name.toLowerCase() === cleanName.toLowerCase());

  /** @type {BrandProfile} */
  const entry = {
    id:
      existingIdx >= 0
        ? current[existingIdx].id
        : `prof_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name: cleanName,
    updatedAt: Date.now(),
    prefs,
  };

  const next = [...current];
  if (existingIdx >= 0) {
    next[existingIdx] = entry;
  } else {
    next.unshift(entry);
  }

  const trimmed = next.slice(0, MAX_PROFILES);
  saveProfilesList(trimmed);
  return { profile: entry, profiles: trimmed };
}

/**
 * Delete a Brand Profile by id.
 * @param {string} id
 * @returns {BrandProfile[]}
 */
export function deleteBrandProfile(id) {
  const next = loadProfiles().filter((p) => p.id !== id);
  saveProfilesList(next);
  return next;
}

/**
 * Serialize saved profiles into a clean versioned JSON string.
 * @param {readonly BrandProfile[]} profiles
 * @returns {string}
 */
export function serializeProfilesForExport(profiles) {
  return JSON.stringify(
    {
      clipplyProfileVersion: 1,
      exportedAt: new Date().toISOString(),
      profiles: profiles.map((p) => ({
        id: p.id,
        name: p.name,
        updatedAt: p.updatedAt,
        prefs: p.prefs,
      })),
    },
    null,
    2
  );
}

/**
 * Strictly parse, validate, sanitize, and import Brand Profile JSON text.
 * Rejects malformed or untrusted JSON without mutating existing profiles or store state.
 * @param {string} jsonText
 * @returns {{ importedCount: number, profiles: BrandProfile[] }}
 */
export function importProfilesFromJson(jsonText) {
  if (typeof jsonText !== 'string' || jsonText.trim().length === 0) {
    throw new Error('Selected profile JSON file is empty.');
  }
  if (jsonText.length > MAX_IMPORT_JSON_BYTES) {
    throw new Error('Profile JSON file exceeds the 256 KB safety limit.');
  }

  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Malformed JSON file. Could not parse studio profile.');
  }

  if (!isSafePlainObject(parsed)) {
    throw new Error('Invalid Clipply profile JSON format.');
  }

  /** @type {unknown[]} */
  let rawEntries = [];
  if (Array.isArray(parsed.profiles)) {
    if (parsed.profiles.length === 0) {
      throw new Error('Profile JSON contains no studio profiles.');
    }
    rawEntries = parsed.profiles;
  } else if (Object.prototype.hasOwnProperty.call(parsed, 'prefs')) {
    rawEntries = [parsed];
  } else {
    throw new Error('JSON does not match the Clipply Brand Profile schema.');
  }

  /** @type {BrandProfile[]} */
  const validated = [];
  for (const item of rawEntries.slice(0, MAX_PROFILES)) {
    const rec = validateProfileRecord(item, true);
    if (rec) validated.push(rec);
  }

  const existing = loadProfiles();
  const merged = [...existing];
  for (const incoming of validated) {
    const dupIdx = merged.findIndex((p) => p.name.toLowerCase() === incoming.name.toLowerCase());
    if (dupIdx >= 0) {
      merged[dupIdx] = { ...incoming, id: merged[dupIdx].id };
    } else {
      merged.unshift(incoming);
    }
  }

  const finalList = merged.slice(0, MAX_PROFILES);
  saveProfilesList(finalList);
  return { importedCount: validated.length, profiles: finalList };
}
