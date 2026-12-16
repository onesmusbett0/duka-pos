/*
 * Product photos, from the camera to storage without passing through a server.
 *
 * A photo is compressed to a small WebP on the till, then uploaded straight to
 * Vercel Blob using a short-lived token the API hands out. The bytes never touch
 * a serverless function, so nothing large has to fit in a request body.
 *
 * The blob's name is the SHA-256 of its bytes. That makes the URL immutable and
 * the same picture stored once, however many products share it, and it means an
 * upload is safe to repeat.
 *
 * Only the URL and the hash travel to the other tills, through the normal sync;
 * each till then fetches the picture once and keeps it locally, so browsing the
 * shelves still works with no internet.
 */
import { upload } from "@vercel/blob/client";
import { db, type Product } from "../db";

async function sha256(blob: Blob): Promise<string> {
  const bytes = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface UploadedPhoto {
  url: string;
  hash: string;
}

/** Sends one compressed photo to storage and reports where it landed. */
export async function uploadPhoto(photo: Blob): Promise<UploadedPhoto> {
  const hash = await sha256(photo);

  // Another product may already carry these exact bytes; if so its URL stands.
  const known = (await db.products.toArray()).find((product) => product.photoHash === hash);
  if (known?.photoUrl) return { url: known.photoUrl, hash };

  const state = await db.syncState.get("sync");
  if (!state?.token) {
    throw new Error("This till is not paired with the shop yet, so a photo cannot be uploaded. It is saved on this till either way.");
  }

  const result = await upload(`products/${hash}.webp`, photo, {
    access: "public",
    contentType: "image/webp",
    handleUploadUrl: "/api/photos/upload",
    headers: { authorization: `Bearer ${state.token}` },
  });
  return { url: result.url, hash };
}

/**
 * Fetches photos that arrived from the other till and keeps them locally.
 *
 * Runs in the background after a pull and gives up quietly when the connection
 * drops; the next sync tries again.
 */
export async function cachePhotos(products: Product[]): Promise<void> {
  for (const product of products) {
    if (!product.photoUrl) continue;
    try {
      const current = await db.products.get(product.id);
      if (current?.imageBlob) continue;
      const response = await fetch(product.photoUrl);
      if (!response.ok) continue;
      const blob = await response.blob();
      await db.products.update(product.id, { imageBlob: blob });
    } catch {
      // Offline, or the blob is gone. The letter tile covers it for now.
    }
  }
}
