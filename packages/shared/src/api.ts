import { encode, decode } from "@msgpack/msgpack";

import type { ServerNote, Status } from "./types.js";

let server = "";

export function setServer(url: string) {
  server = url.replace(/\/+$/, "");
}

export function getServer() {
  return server;
}

function api(path: string) {
  return `${server}/api/v3/${path}`;
}

/**
 * Coerces a decoded msgpack byte field into a Uint8Array. Current servers emit
 * bin format (already a Uint8Array after decoding); older servers emitted
 * arrays of ints. Anything else - particularly array-like objects, whose
 * length property would make the constructor iterate billions of times - is
 * treated as empty: it can only come from a broken or hostile server, and the
 * note would be undecryptable either way. Arrays are bounded by the payload
 * itself, so converting them cannot amplify anything.
 */
function coerceBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (Array.isArray(value)) return new Uint8Array(value as number[]);
  return new Uint8Array();
}

export async function create(note: ServerNote): Promise<{ id: string }> {
  const res = await fetch(api("notes"), {
    method: "POST",
    headers: { "content-type": "application/msgpack" },
    body: encode(note),
  });
  if (!res.ok) {
    // The backend explains validation rejections in plain text ("views too
    // high", ...). Surface it instead of a generic failure so users learn
    // which constraint they hit.
    const detail = await res.text().catch(() => "");
    throw new Error(detail.trim() || "create failed");
  }
  const buf = await res.arrayBuffer();
  const data = decode(new Uint8Array(buf)) as any;
  if (typeof data?.id !== "string") throw new Error("invalid response");
  return { id: data.id };
}

export async function info(id: string): Promise<ServerNote["meta"] | null> {
  const res = await fetch(api(`notes/${encodeURIComponent(id)}`));
  if (!res.ok) return null;
  const buf = await res.arrayBuffer();
  const data = decode(new Uint8Array(buf)) as any;
  const meta = data?.meta as ServerNote["meta"] | undefined;
  if (!meta) return null;
  meta.extra = coerceBytes(meta.extra);
  return meta;
}

export async function get(id: string): Promise<ServerNote | null> {
  const res = await fetch(api(`notes/${encodeURIComponent(id)}`), { method: "DELETE" });
  if (!res.ok) return null;
  const buf = await res.arrayBuffer();
  const data = decode(new Uint8Array(buf)) as any;
  const meta = (data?.meta ?? {}) as ServerNote["meta"];
  meta.extra = coerceBytes(meta.extra);
  const d = data?.data;
  return { meta, data: coerceBytes(d) } satisfies ServerNote;
}

export async function status(): Promise<Status> {
  const res = await fetch(api("status"));
  if (!res.ok) throw new Error("status failed");
  return res.json();
}