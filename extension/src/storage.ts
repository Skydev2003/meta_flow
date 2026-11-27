import type { Episode, EpisodeImport } from "./episode";

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("meta-flow", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("episode");
      request.result.createObjectStore("images");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function read<T>(store: string, key: string): Promise<T | undefined> {
  const database = await openDatabase();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const request = database.transaction(store).objectStore(store).get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
}

export const loadEpisode = () => read<Episode>("episode", "current");
export const loadImage = (id: string) => read<File>("images", id);

export async function saveEpisode(episode: Episode, images?: EpisodeImport["images"], previousRun?: Episode) {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(images ? ["episode", "images"] : ["episode"], "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error("บันทึกคิวไม่สำเร็จ"));
      const episodes = transaction.objectStore("episode");
      episodes.put(episode, "current");
      if (previousRun) episodes.put(previousRun, "previous-run");
      if (images) {
        const store = transaction.objectStore("images");
        store.clear();
        for (const [id, file] of images) store.put(file, id);
      }
    });
  } finally {
    database.close();
  }
}
