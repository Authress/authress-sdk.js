const FOUND_KEY_TTL_MS = 60 * 60 * 1000;
const KEY_NOT_FOUND_TTL_MS = 60 * 1000;
const MAXIMUM_ENTRIES_PER_KIND = 1000;

/**
 * Keeps the public key of each verification key id for an hour and then fetches it from Authress again, so that a key deleted in Authress stops verifying tokens within the hour no matter how often it is used.
 * A key id that Authress does not know is remembered as empty for a minute, so that unknown key ids sent by an attacker cause one fetch each and not one per request.
 * When Authress cannot be reached the last answer is used, whether that was a key or empty, and when there is no last answer the failure is thrown.
 */
class VerificationKeyCache {
  constructor() {
    this.foundKeys = new Map();
    this.emptyKeys = new Map();
    this.pendingFetches = new Map();
  }

  /**
   * @param {string} cacheKey Must include the JWKS url and the key id, the same key id requested from two different service clients or accounts has two different answers.
   * @param {function(): Promise<Object|null>} fetchFromSource Resolves the key, null when Authress does not have the key, and throws when it cannot be determined.
   * @returns {Promise<Object|null>} The key, or null when there is no such key.
   */
  async get(cacheKey, fetchFromSource) {
    const entry = this.foundKeys.get(cacheKey) || this.emptyKeys.get(cacheKey);
    if (entry && Date.now() < entry.fetchedAt + (entry.key ? FOUND_KEY_TTL_MS : KEY_NOT_FOUND_TTL_MS)) {
      return entry.key;
    }

    try {
      if (!this.pendingFetches.has(cacheKey)) {
        this.pendingFetches.set(cacheKey, fetchFromSource().then(key => {
          this.store(cacheKey, key);
          return key;
        }).finally(() => this.pendingFetches.delete(cacheKey)));
      }
      return await this.pendingFetches.get(cacheKey);
    } catch (error) {
      if (entry) {
        return entry.key;
      }
      throw error;
    }
  }

  store(cacheKey, key) {
    this.foundKeys.delete(cacheKey);
    this.emptyKeys.delete(cacheKey);
    const entries = key ? this.foundKeys : this.emptyKeys;
    entries.set(cacheKey, { key, fetchedAt: Date.now() });
    // Maps iterate in insertion order, and every store re-inserts, so the first entry is the one fetched longest ago.
    while (entries.size > MAXIMUM_ENTRIES_PER_KIND) {
      entries.delete(entries.keys().next().value);
    }
  }
}

module.exports = VerificationKeyCache;
