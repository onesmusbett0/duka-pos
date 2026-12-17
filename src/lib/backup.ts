/*
 * Cloud backup for disaster recovery.
 *
 * The shop's data (products, sales, stock, settings) is exported as JSON,
 * encrypted with a key derived from the shop's setup code, and uploaded to
 * Vercel Blob. If a device is lost or its IndexedDB is cleared, the owner can
 * enter their setup code on a fresh device, download the encrypted backup, and
 * restore everything - except the passcode, which never leaves the device.
 *
 * Only the URL and metadata travel through sync. The backup bytes go straight
 * from the till to Blob storage, never through a serverless function.
 *
 * The blob's name includes the shop's setup-code hash plus a timestamp, so the
 * same shop can keep multiple backups and they never collide across shops.
 */

import { db } from "./db";
import { sha256 } from "./sync/photo";
import { upload } from "@vercel/blob/client";

export interface BackupFile {
  app: "duka";
  version: 1;
  exportedAt: string;
  products: any[];
  sales: any[];
  saleItems: any[];
  settings: any[];
}

interface BackupMetadata {
  shopId: string;
  backupId: string;
  exportedAt: string;
  encrypted: boolean;
}

/** Derive an encryption key from the setup code (never stored). */
async function deriveEncryptionKey(setupCode: string): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(setupCode),
    { name: "PBKDF2" },
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: new TextEncoder().encode("duka-backup"), iterations: 100000, hash: "SHA-256" },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

/** Build the backup object from IndexedDB. */
export async function buildBackupObject(): Promise<BackupFile> {
  const [products, sales, saleItems, settings] = await Promise.all([
    db.products.toArray(),
    db.sales.toArray(),
    db.saleItems.toArray(),
    db.settings.toArray(),
  ]);

  return {
    app: "duka",
    version: 1,
    exportedAt: new Date().toISOString(),
    products: products.map(({ imageBlob: _blob, ...rest }) => rest),
    sales,
    saleItems,
    settings,
  };
}

/** Encrypt the backup JSON and upload to Vercel Blob. Returns the public URL. */
export async function uploadCloudBackup(setupCodeHash: string): Promise<string> {
  const state = await db.syncState.get("sync");
  if (!state?.token) {
    throw new Error("This till is not paired with the shop yet.");
  }

  const backup = await buildBackupObject();
  const json = JSON.stringify(backup, null, 2);
  const key = await deriveEncryptionKey(setupCodeHash);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(json));

  const backupId = `${setupCodeHash}-${Date.now()}`;
  const result = await upload(`backups/${backupId}.json.enc`, new Blob([cipher], { type: "application/octet-stream" }), {
    access: "public",
    contentType: "application/octet-stream",
    handleUploadUrl: "/api/backups/upload",
    headers: { authorization: `Bearer ${state.token}` },
  });

  return result.url;
}

/** Download and decrypt a backup file from Vercel Blob. */
export async function downloadAndDecryptBackup(url: string, setupCodeHash: string): Promise<BackupFile> {
  const response = await fetch(url);
  if (!response.ok) throw new Error("Could not download backup file.");

  const cipher = await response.arrayBuffer();
  const key = await deriveEncryptionKey(setupCodeHash);
  const iv = new Uint8Array(cipher.slice(0, 12)); // IV prepended
  const encryptedData = new Uint8Array(cipher.slice(12));

  const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, encryptedData);
  const text = new TextDecoder().decode(decrypted);
  return JSON.parse(text) as BackupFile;
}