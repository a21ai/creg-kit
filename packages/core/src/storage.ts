// Parameterized local IndexedDB store + TWA1 WebCrypto E2E encryption helpers
// extracted from Twetch web/src/aichat/{db,crypto}.ts.
import type { ThreadDoc } from "./types";

const MAGIC = new Uint8Array([0x54, 0x57, 0x41, 0x31]); // "TWA1"
const enc = new TextEncoder();
const dec = new TextDecoder();

export function masterKeyMessage(namespace: string, identity: string): string {
  return `${namespace} encryption key\n${identity}`;
}

export async function deriveMasterKey(
  signatureBytes: Uint8Array,
  namespace: string,
  identity: string,
): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey("raw", signatureBytes as BufferSource, "HKDF", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: enc.encode(`${namespace}|${identity}`),
      info: enc.encode("twa1-master-aes-gcm"),
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function sealEnvelope(
  master: CryptoKey,
  aad: string,
  plaintext: unknown,
): Promise<Uint8Array> {
  const rawChatKey = crypto.getRandomValues(new Uint8Array(32));
  const chatKey = await crypto.subtle.importKey("raw", rawChatKey, "AES-GCM", false, ["encrypt"]);
  const wrapIv = crypto.getRandomValues(new Uint8Array(12));
  const dataIv = crypto.getRandomValues(new Uint8Array(12));
  const aadBytes = enc.encode(aad);
  const wrapped = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: wrapIv, additionalData: aadBytes }, master, rawChatKey),
  );
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: dataIv, additionalData: aadBytes },
      chatKey,
      enc.encode(JSON.stringify(plaintext)),
    ),
  );
  const out = new Uint8Array(MAGIC.length + wrapIv.length + wrapped.length + dataIv.length + cipher.length);
  let offset = 0;
  out.set(MAGIC, offset);
  offset += MAGIC.length;
  out.set(wrapIv, offset);
  offset += wrapIv.length;
  out.set(wrapped, offset);
  offset += wrapped.length;
  out.set(dataIv, offset);
  offset += dataIv.length;
  out.set(cipher, offset);
  return out;
}

export async function openEnvelope<T>(master: CryptoKey, aad: string, blob: Uint8Array): Promise<T> {
  if (blob.length < 4 + 12 + 48 + 12 + 16) throw new Error("Corrupted TWA1 envelope");
  for (let i = 0; i < 4; i += 1) {
    if (blob[i] !== MAGIC[i]) throw new Error("Unsupported envelope header");
  }
  const aadBytes = enc.encode(aad);
  const wrapIv = blob.subarray(4, 16);
  const wrapped = blob.subarray(16, 64);
  const dataIv = blob.subarray(64, 76);
  const cipher = blob.subarray(76);
  const rawChatKey = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: wrapIv, additionalData: aadBytes }, master, wrapped),
  );
  const chatKey = await crypto.subtle.importKey("raw", rawChatKey, "AES-GCM", false, ["decrypt"]);
  const plain = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: dataIv, additionalData: aadBytes }, chatKey, cipher),
  );
  return JSON.parse(dec.decode(plain)) as T;
}

export interface CregPrefs {
  model?: string;
  thinkingLevel?: "low" | "medium" | "high" | "extra";
  nitro?: boolean;
  favorites?: string[];
}

export class CregLocalDb<TAction = Record<string, unknown>, TExtra = Record<string, unknown>> {
  private readonly dbName: string;
  private dbPromise: Promise<IDBDatabase> | null = null;
  private memoryThreads = new Map<string, ThreadDoc<TAction, TExtra>>();
  private memoryPrefs: CregPrefs = {};

  constructor(dbName: string) {
    this.dbName = dbName;
  }

  private open(): Promise<IDBDatabase> | null {
    if (typeof indexedDB === "undefined") return null;
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(this.dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("threads")) {
          db.createObjectStore("threads", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("prefs")) {
          db.createObjectStore("prefs");
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.dbPromise;
  }

  async listThreads(): Promise<ThreadDoc<TAction, TExtra>[]> {
    const p = this.open();
    if (!p) {
      return [...this.memoryThreads.values()].sort((a, b) => b.updatedMs - a.updatedMs);
    }
    try {
      const db = await p;
      return await new Promise((resolve, reject) => {
        const tx = db.transaction("threads", "readonly");
        const req = tx.objectStore("threads").getAll();
        req.onsuccess = () => {
          const rows = (req.result as ThreadDoc<TAction, TExtra>[]) ?? [];
          rows.sort((a, b) => b.updatedMs - a.updatedMs);
          resolve(rows);
        };
        req.onerror = () => reject(req.error);
      });
    } catch {
      return [...this.memoryThreads.values()].sort((a, b) => b.updatedMs - a.updatedMs);
    }
  }

  async putThread(doc: ThreadDoc<TAction, TExtra>): Promise<void> {
    this.memoryThreads.set(doc.id, doc);
    const p = this.open();
    if (!p) return;
    try {
      const db = await p;
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("threads", "readwrite");
        tx.objectStore("threads").put(doc);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // fall back to in-memory copy
    }
  }

  async deleteThread(id: string): Promise<void> {
    this.memoryThreads.delete(id);
    const p = this.open();
    if (!p) return;
    try {
      const db = await p;
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("threads", "readwrite");
        tx.objectStore("threads").delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // ignore
    }
  }

  async clearThreads(): Promise<void> {
    this.memoryThreads.clear();
    const p = this.open();
    if (!p) return;
    try {
      const db = await p;
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("threads", "readwrite");
        tx.objectStore("threads").clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // ignore
    }
  }

  async getPrefs(): Promise<CregPrefs> {
    const p = this.open();
    if (!p) return { ...this.memoryPrefs };
    try {
      const db = await p;
      return await new Promise((resolve, reject) => {
        const tx = db.transaction("prefs", "readonly");
        const req = tx.objectStore("prefs").get("default");
        req.onsuccess = () => resolve((req.result as CregPrefs) ?? {});
        req.onerror = () => reject(req.error);
      });
    } catch {
      return { ...this.memoryPrefs };
    }
  }

  async setPrefs(prefs: CregPrefs): Promise<void> {
    this.memoryPrefs = { ...prefs };
    const p = this.open();
    if (!p) return;
    try {
      const db = await p;
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("prefs", "readwrite");
        tx.objectStore("prefs").put(prefs, "default");
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // ignore
    }
  }
}
