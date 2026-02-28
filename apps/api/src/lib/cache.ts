/**
 * Lightweight in-memory TTL cache module.
 *
 * Provides a simple, in-memory cache with TTL (Time-To-Live) support for storing
 * and retrieving data without external dependencies. Designed as a temporary solution
 * for initial development phases, with plans to migrate to Redis (ioredis) in later
 * development phases.
 *
 * @module cache
 * @example
 * // Simple get/set usage
 * cache.set('user:123', userData);
 * const user = cache.get('user:123', 60000); // 60s TTL
 *
 * @example
 * // Lazy fetch with automatic caching
 * const data = await cache.getOrFetch(
 *   'disasters:latest',
 *   300000, // 5 minutes
 *   () => fetchDisastersFromAPI()
 * );
 */

/**
 * Internal cache entry structure.
 * @interface CacheEntry
 * @template T - The type of data being cached
 */
interface CacheEntry<T> {
    /** The cached data payload */
    data: T;
    /** Unix timestamp (milliseconds) when the data was cached */
    cachedAt: number;
}


const store = new Map<string, CacheEntry<unknown>>();

/**
 * Retrieves a value from the cache if it exists and hasn't expired.
 *
 * @template T - The expected type of the cached value
 * @param {string} key - The cache key identifier
 * @param {number} ttlMs - Time-to-live in milliseconds. If the cached data is older than this duration, it will be considered expired and removed.
 * @returns {T | null} The cached data if found and valid, or null if not found or expired
 *
 * @example
 * const user = cache.get<User>('user:123', 60000);
 * if (user) {
 *   console.log('Found cached user:', user);
 * }
 */
export function get<T>(key: string, ttlMs: number): T | null {
    const entry = store.get(key) as CacheEntry<T> | undefined;
    if (!entry) return null;
    if (Date.now() - entry.cachedAt > ttlMs) {
        store.delete(key);
        return null;
    }
    return entry.data;
}

/**
 * Stores a value in the cache with the current timestamp.
 *
 * The timestamp is used to determine expiration based on TTL when the value is retrieved.
 * Overwriting an existing key will reset its cached timestamp to the current time.
 *
 * @template T - The type of the value being cached
 * @param {string} key - The cache key identifier
 * @param {T} data - The value to cache
 *
 * @example
 * const userData = { id: 123, name: 'John' };
 * cache.set('user:123', userData);
 */
export function set<T>(key: string, data: T): void {
    store.set(key, {data, cachedAt: Date.now()});
}

/**
 * Attempts to retrieve a value from cache, or fetches and caches it if not found or expired.
 *
 * This is a convenience function that combines cache lookup and population. If the value
 * exists in cache and hasn't expired, it is returned immediately without calling the fetcher.
 * If the value is missing or expired, the fetcher function is called to retrieve fresh data,
 * which is then cached for future requests.
 *
 * @template T - The type of the value being cached and fetched
 * @param {string} key - The cache key identifier
 * @param {number} ttlMs - Time-to-live in milliseconds for the cached value
 * @param {() => Promise<T>} fetcher - An async function that returns fresh data. Only called if cache miss or expiration occurs.
 * @returns {Promise<T>} A promise that resolves with either the cached value or freshly fetched data
 *
 * @example
 * const disasters = await cache.getOrFetch(
 *   'disasters:latest',
 *   300000, // 5 minutes
 *   async () => {
 *     const response = await fetch('https://api.example.com/disasters');
 *     return response.json();
 *   }
 * );
 */
export async function getOrFetch<T>(
    key: string,
    ttlMs: number,
    fetcher: () => Promise<T>
): Promise<T> {
    const cached = get<T>(key, ttlMs);
    if (cached !== null) return cached;
    const fresh = await fetcher();
    set(key, fresh);
    return fresh;
}