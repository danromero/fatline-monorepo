/** What the app keeps on this computer: its keys, its session, and the last answers it read. One key, one value. */
export interface Store {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
}

/** For tests, and for a browser that refuses IndexedDB, where the app works but forgets on reload. */
export function memoryStore(): Store {
  const map = new Map<string, unknown>();
  return {
    get: async <T>(key: string) => map.get(key) as T | undefined,
    set: async (key, value) => void map.set(key, value),
    delete: async (key) => void map.delete(key),
    clear: async () => map.clear(),
  };
}

/** IndexedDB, which keeps keys that script can use but not read (CryptoKey), unlike localStorage. */
export function browserStore(name = "fatline"): Store {
  const opened = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("kv");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const run = async <T>(mode: IDBTransactionMode, work: (kv: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await opened;
    return new Promise<T>((resolve, reject) => {
      const request = work(db.transaction("kv", mode).objectStore("kv"));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  };
  return {
    get: <T>(key: string) => run<T | undefined>("readonly", (kv) => kv.get(key)),
    set: async (key, value) => void (await run("readwrite", (kv) => kv.put(value, key))),
    delete: async (key) => void (await run("readwrite", (kv) => kv.delete(key))),
    clear: async () => void (await run("readwrite", (kv) => kv.clear())),
  };
}
