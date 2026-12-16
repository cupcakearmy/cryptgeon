import { encode, decode } from "@msgpack/msgpack";
import { compress, decompress } from "./compression.js";
import {
  N,
  deriveKey,
  encrypt,
  decrypt,
  generateKey,
  randomBytes,
} from "./crypto.js";
import type { FileDTO, NoteContent } from "./types.js";

export type NoteInput =
  | { type: "text"; text: string }
  | { type: "files"; files: FileDTO[] };

export type PackResult = {
  data: Uint8Array;
  extra: Uint8Array;
  key: Uint8Array;
};



export function packContent(input: NoteInput, password?: string): PackResult {
  let key: Uint8Array;
  let extra: Uint8Array;
  if (password) {
    const salt = randomBytes(16);
    key = deriveKey(password, salt);
    extra = encode({ salt, N, r: 8, p: 1 });
  } else {
    key = generateKey();
    extra = new Uint8Array();
  }

  const content: NoteContent =
    input.type === "text"
      ? { type: "text", data: input.text }
      : { type: "files", data: input.files };

  const encoded = encrypt(compress(encode(content)), key);
  return { data: encoded, extra, key };
}

/**
 * Extracts the KDF salt from a note's extra payload with validation.
 *
 * The extra payload comes from the note creator, not the victim's client, so
 * it cannot be trusted: a crafted msgpack map can put an array-like object in
 * the salt field whose huge length property would make the Uint8Array
 * constructor iterate billions of times and pin the opener's main thread.
 * Key derivation happens outside the decryption worker, so the worker timeout
 * does not protect against this. Honest clients always encode a 16-byte
 * Uint8Array; anything else makes the note undecryptable anyway.
 */
export function extractSalt(extra: Uint8Array): Uint8Array {
  let parsed: unknown;
  try {
    parsed = decode(extra);
  } catch {
    throw new Error("Malformed key derivation parameters");
  }
  const salt = (parsed as { salt?: unknown } | null)?.salt;
  if (salt instanceof Uint8Array) {
    if (salt.length === 0 || salt.length > 128) {
      throw new Error("Malformed key derivation parameters");
    }
    return salt;
  }
  if (Array.isArray(salt) && salt.length > 0 && salt.length <= 128) {
    // Bounded by the payload size, so conversion cannot amplify anything.
    return new Uint8Array(salt as number[]);
  }
  throw new Error("Malformed key derivation parameters");
}

export function unpackContent(data: Uint8Array, key: Uint8Array): NoteContent {
  const content = decode(decompress(decrypt(data, key))) as NoteContent;
  if (content.type !== "text" && content.type !== "files") {
    throw new Error("Unknown content type");
  }
  if (content.type === "files") {
    if (!Array.isArray(content.data)) {
      throw new Error("Malformed files payload");
    }
    // Entries come from the note creator, not the victim's client. Tolerate
    // missing metadata but never let a crafted entry crash the opener.
    for (const [i, entry] of content.data.entries()) {
      if (!entry || typeof entry !== "object") {
        throw new Error("Malformed files payload");
      }
      const file = entry as Partial<FileDTO> & { data: unknown };
      file.name = typeof file.name === "string" && file.name ? file.name : `file-${i}`;
      file.mime = typeof file.mime === "string" ? file.mime : "application/octet-stream";
      // Only true arrays are converted: strings and plain objects are
      // array-like too, and a crafted object with a huge length property
      // would make the Uint8Array constructor iterate billions of times,
      // pinning the opener's CPU. Real arrays are bounded by the size of
      // the decrypted payload itself, so they cannot amplify anything.
      file.data =
        file.data instanceof Uint8Array
          ? file.data
          : new Uint8Array(Array.isArray(file.data) ? (file.data as number[]) : []);
      file.size = typeof file.size === "number" ? file.size : file.data.length;
    }
  }
  if (content.type === "text" && typeof content.data !== "string") {
    throw new Error("Malformed text payload");
  }
  return content;
}