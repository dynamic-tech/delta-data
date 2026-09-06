/**
 * Envelope encryption for cloud credentials.
 *
 * Credential payloads are never stored in plaintext. They are sealed with
 * AES-256-GCM using a key derived from the server-only
 * CREDENTIALS_ENCRYPTION_KEY secret, and only unsealed inside server code that
 * needs to sign a request to the user's cloud provider.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const VERSION = "v1";

function key(): Buffer {
  const raw = process.env["CREDENTIALS_ENCRYPTION_KEY"];
  if (!raw) throw new Error("CREDENTIALS_ENCRYPTION_KEY is not configured");
  // Derive a fixed 32-byte key from the stored secret (any length/charset).
  return createHash("sha256").update(raw, "utf8").digest();
}

export type SealedCredentials = {
  __enc: typeof VERSION;
  data: string;
};

export function isSealed(value: unknown): value is SealedCredentials {
  return (
    !!value &&
    typeof value === "object" &&
    (value as { __enc?: unknown }).__enc === VERSION &&
    typeof (value as { data?: unknown }).data === "string"
  );
}

/** Encrypt a credential payload into an opaque, storable JSON value. */
export function sealCredentials(payload: Record<string, unknown>): SealedCredentials {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return {
    __enc: VERSION,
    data: Buffer.concat([iv, cipher.getAuthTag(), ct]).toString("base64"),
  };
}

/**
 * Decrypt a stored payload. Legacy plaintext rows (written before encryption
 * was introduced) are returned as-is so existing connections keep working.
 */
export function openCredentials(stored: unknown): Record<string, unknown> {
  if (!isSealed(stored)) return (stored ?? {}) as Record<string, unknown>;
  const buf = Buffer.from(stored.data, "base64");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const ct = buf.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", key(), iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  return JSON.parse(plain) as Record<string, unknown>;
}

/**
 * Load and decrypt the credentials for a connection owned by `userId`.
 * Transparently re-seals legacy plaintext rows on first read.
 */
export async function loadCredentials(
  connectionId: string,
  userId?: string,
): Promise<Record<string, unknown> | null> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  let q = supabaseAdmin.from("cloud_credentials").select("payload").eq("connection_id", connectionId);
  if (userId) q = q.eq("user_id", userId);
  const { data } = await q.maybeSingle();
  if (!data) return null;
  const opened = openCredentials(data.payload);
  if (!isSealed(data.payload)) {
    // Upgrade at-rest storage for rows written before encryption existed.
    await supabaseAdmin
      .from("cloud_credentials")
      .update({ payload: sealCredentials(opened) as never })
      .eq("connection_id", connectionId);
  }
  return opened;
}
