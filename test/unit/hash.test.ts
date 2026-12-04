import { describe, it, expect } from "vitest";
import { isBinary, normalizeEol, contentHash } from "../../src/core/hash";

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const dec = (b: Uint8Array): string => new TextDecoder().decode(b);

describe("isBinary", () => {
  it("text without a NUL byte is not binary", () => {
    expect(isBinary(enc("hello\nworld\r\n"))).toBe(false);
  });

  it("a NUL byte in the first 8000 bytes marks it binary", () => {
    expect(isBinary(new Uint8Array([0x00, 0x61, 0x62]))).toBe(true);
  });

  it("a NUL byte beyond the first 8000 bytes does NOT mark it binary", () => {
    const bytes = new Uint8Array(8001).fill(0x41); // 8000 'A's then a NUL
    bytes[8000] = 0x00;
    expect(isBinary(bytes)).toBe(false);
  });
});

describe("normalizeEol", () => {
  it("converts CRLF to LF", () => {
    expect(dec(normalizeEol(enc("a\r\nb\r\n")))).toBe("a\nb\n");
  });

  it("converts a lone CR to LF", () => {
    expect(dec(normalizeEol(enc("a\rb")))).toBe("a\nb");
  });

  it("leaves existing LF untouched and preserves other bytes", () => {
    expect(dec(normalizeEol(enc("a\nb")))).toBe("a\nb");
  });
});

describe("contentHash", () => {
  it("CRLF and LF text produce the same hash", () => {
    expect(contentHash(enc("a\r\nb\r\nc"))).toBe(contentHash(enc("a\nb\nc")));
  });

  it("binary content (NUL present) keeps CRLF distinct from LF", () => {
    const crlf = new Uint8Array([0x00, 0x61, 0x0d, 0x0a]);
    const lf = new Uint8Array([0x00, 0x61, 0x0a]);
    expect(isBinary(crlf)).toBe(true);
    expect(contentHash(crlf)).not.toBe(contentHash(lf));
  });

  it("returns the 64-char lowercase hex SHA-256 of the normalized text", () => {
    expect(contentHash(enc("hello"))).toBe(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
    );
  });
});
