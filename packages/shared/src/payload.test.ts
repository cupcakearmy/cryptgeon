import { describe, expect, it } from "vitest";
import { encode } from "@msgpack/msgpack";
import { extractSalt, packContent, unpackContent } from "./payload";
import { bytesToUtf8, utf8ToBytes, generateKey, encrypt, deriveKey } from "./crypto";
import { compress } from "./compression";

describe("payload", () => {
  it("round-trips a text note through the full pipeline", () => {
    const { data, extra, key } = packContent({ type: "text", text: "hello world" });
    expect(extra.length).toBe(0);
    const content = unpackContent(data, key);
    expect(content).toEqual({ type: "text", data: "hello world" });
  });

  it("round-trips with a password and sets extra", () => {
    const { data, extra, key } = packContent({ type: "text", text: "secret" }, "pw123");
    expect(extra.length).toBeGreaterThan(0);
    const content = unpackContent(data, key);
    expect(content).toEqual({ type: "text", data: "secret" });
  });

  it("round-trips files (FileDTO)", () => {
    const file = { name: "a.txt", mime: "text/plain", size: 5, data: utf8ToBytes("hello") };
    const { data, key } = packContent({ type: "files", files: [file] });
    const content = unpackContent(data, key);
    expect(content.type).toBe("files");
    if (content.type === "files") {
      expect(content.data).toHaveLength(1);
      expect(content.data[0]!.name).toBe("a.txt");
      expect(bytesToUtf8(content.data[0]!.data)).toBe("hello");
    }
  });
});

describe("payload hardening", () => {
  it("normalizes malformed file entries instead of crashing the opener", () => {
    // Crafted plaintext: a note creator can encode entries with missing or
    // mistyped fields. The opener must not crash on them.
    const crafted = encode({
      type: "files",
      data: [
        { name: "ok.txt", mime: "text/plain", size: 2, data: utf8ToBytes("hi") },
        { data: Array.from(utf8ToBytes("x")) }, // no name/mime/size, data as plain array
        { name: "nodata.txt" }, // no data at all
      ],
    });
    const key = generateKey();
    const ct = encrypt(compress(crafted), key);
    const content = unpackContent(ct, key);
    if (content.type !== "files") throw new Error("expected files");
    expect(content.data[0]!.name).toBe("ok.txt");
    expect(content.data[1]!.name).toBe("file-1");
    expect(content.data[1]!.mime).toBe("application/octet-stream");
    expect(bytesToUtf8(content.data[1]!.data)).toBe("x");
    expect(content.data[2]!.data).toBeInstanceOf(Uint8Array);
    expect(content.data[2]!.size).toBe(0);
  });

  it("does not hang on crafted array-like data with huge length", () => {
    // A crafted entry can carry a plain object or string as data. Both are
    // array-like, and a huge length property would make the Uint8Array
    // constructor iterate billions of times, pinning the opener's CPU.
    const crafted = encode({
      type: "files",
      data: [
        { name: "evil.bin", data: { length: 4e9 } },
        { name: "evil2.bin", data: "AAAA" },
      ],
    });
    const key = generateKey();
    const ct = encrypt(compress(crafted), key);
    const start = Date.now();
    const content = unpackContent(ct, key);
    expect(Date.now() - start).toBeLessThan(1000);
    if (content.type !== "files") throw new Error("expected files");
    expect(content.data[0]!.data).toBeInstanceOf(Uint8Array);
    expect(content.data[0]!.data.length).toBe(0);
    expect(content.data[1]!.data.length).toBe(0);
  });

  it("rejects non-object file entries", () => {
    const crafted = encode({ type: "files", data: [null, "just-a-string"] });
    const key = generateKey();
    const ct = encrypt(compress(crafted), key);
    expect(() => unpackContent(ct, key)).toThrow("Malformed files payload");
  });

  it("rejects malformed text payloads", () => {
    const crafted = encode({ type: "text", data: 42 });
    const key = generateKey();
    const ct = encrypt(compress(crafted), key);
    expect(() => unpackContent(ct, key)).toThrow("Malformed text payload");
  });
});

describe("extractSalt", () => {
  it("roundtrips honest kdf params", async () => {
    const packed = packContent({ type: "text", text: "hi" }, "pw1234");
    const salt = extractSalt(packed.extra);
    expect(salt).toBeInstanceOf(Uint8Array);
    expect(salt.length).toBe(16);
    // The full client chain: extracted salt derives a key that decrypts.
    const key = deriveKey("pw1234", salt);
    const content = unpackContent(packed.data, key);
    expect(content).toEqual({ type: "text", data: "hi" });
    const wrong = deriveKey("nope", salt);
    expect(() => unpackContent(packed.data, wrong)).toThrow();
  });

  it("rejects malformed extra fast", async () => {
    expect(() => extractSalt(new Uint8Array())).toThrow();
    expect(() => extractSalt(new Uint8Array([1, 2, 3]))).toThrow();
    expect(() => extractSalt(encode({ salt: null }))).toThrow();
    expect(() => extractSalt(encode({ salt: "" }))).toThrow();
    expect(() => extractSalt(encode({ other: 1 }))).toThrow();
  });

  it("rejects array-like length bombs without iterating them", async () => {
    // A crafted object with a huge length property must be rejected
    // structurally, before any Uint8Array conversion could iterate it.
    const bomb = encode({ salt: { length: 4e9 } });
    const start = Date.now();
    expect(() => extractSalt(new Uint8Array(bomb))).toThrow();
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it("rejects oversized and empty salts", async () => {
    expect(() => extractSalt(encode({ salt: new Uint8Array(0) }))).toThrow();
    expect(() => extractSalt(encode({ salt: new Uint8Array(200) }))).toThrow();
    expect(extractSalt(encode({ salt: new Uint8Array(16) })).length).toBe(16);
  });
});
