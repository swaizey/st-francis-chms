import { HttpError } from "./http.js";

const EXECUTABLE_SIGNATURES: Array<{ name: string; bytes: number[] }> = [
  { name: "ELF executable", bytes: [0x7f, 0x45, 0x4c, 0x46] },
  { name: "Mach-O executable", bytes: [0xfe, 0xed, 0xfa, 0xce] },
  { name: "Mach-O executable", bytes: [0xcf, 0xfa, 0xed, 0xfe] },
  { name: "ZIP/JAR/APK archive", bytes: [0x50, 0x4b, 0x03, 0x04] },
  { name: "RAR archive", bytes: [0x52, 0x61, 0x72, 0x21] },
  { name: "7-Zip archive", bytes: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c] },
];

function text(bytes: Uint8Array): string {
  return new TextDecoder("latin1").decode(bytes);
}

function startsWith(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  return signature.every((value, index) => bytes[offset + index] === value);
}

function containsBytes(bytes: Uint8Array, signature: number[], start = 0): boolean {
  if (signature.length === 0 || start + signature.length > bytes.length) return false;
  for (let index = start; index <= bytes.length - signature.length; index++) {
    if (startsWith(bytes, signature, index)) return true;
  }
  return false;
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset]
    | (bytes[offset + 1] << 8)
    | (bytes[offset + 2] << 16)
    | (bytes[offset + 3] << 24)
  ) >>> 0;
}

function containsDosWindowsExecutable(bytes: Uint8Array): boolean {
  for (let offset = 0; offset + 28 <= bytes.length; offset++) {
    if (!startsWith(bytes, [0x4d, 0x5a], offset)) continue;

    const availableBytes = bytes.length - offset;
    const lastPageBytes = readUint16LE(bytes, offset + 2);
    const pageCount = readUint16LE(bytes, offset + 4);
    const relocationCount = readUint16LE(bytes, offset + 6);
    const headerParagraphs = readUint16LE(bytes, offset + 8);
    const relocationOffset = readUint16LE(bytes, offset + 24);
    const headerBytes = headerParagraphs * 16;
    const executableBytes = lastPageBytes === 0
      ? pageCount * 512
      : (pageCount - 1) * 512 + lastPageBytes;

    if (
      lastPageBytes > 511
      || pageCount === 0
      || headerParagraphs < 2
      || headerBytes > executableBytes
      || executableBytes > availableBytes
      || relocationOffset < 28
      || relocationOffset + relocationCount * 4 > headerBytes
    ) continue;

    if (availableBytes >= 64) {
      const peOffset = readUint32LE(bytes, offset + 60);
      if (
        peOffset >= headerBytes
        && peOffset + 4 <= executableBytes
        && startsWith(bytes, [0x50, 0x45, 0x00, 0x00], offset + peOffset)
      ) return true;
    }

    return true;
  }
  return false;
}

function rejected(message: string): never {
  throw new HttpError(400, `Upload rejected: ${message}`);
}

function scanForHiddenExecutables(bytes: Uint8Array): void {
  if (containsDosWindowsExecutable(bytes)) {
    rejected("embedded DOS/Windows executable data detected");
  }
  for (const signature of EXECUTABLE_SIGNATURES) {
    if (containsBytes(bytes, signature.bytes, 0)) {
      rejected(`embedded ${signature.name} data detected`);
    }
  }
}

function scanJpeg(bytes: Uint8Array): void {
  if (!startsWith(bytes, [0xff, 0xd8, 0xff])) rejected("invalid JPEG header");
  const end = bytes.length - 2;
  if (bytes[end] !== 0xff || bytes[end + 1] !== 0xd9) {
    rejected("invalid or truncated JPEG file");
  }

  let offset = 2;
  let width = 0;
  let height = 0;
  while (offset + 4 <= bytes.length && bytes[offset] === 0xff) {
    let marker = bytes[offset + 1];
    offset += 2;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) continue;
    if (offset + 2 > bytes.length) rejected("invalid JPEG structure");
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    if (length < 2 || offset + length > bytes.length) rejected("invalid JPEG segment");
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
      if (length < 7) rejected("invalid JPEG dimensions");
      height = (bytes[offset + 3] << 8) | bytes[offset + 4];
      width = (bytes[offset + 5] << 8) | bytes[offset + 6];
    }
    offset += length;
  }
  if (width < 1 || height < 1 || width > 10000 || height > 10000) {
    rejected("JPEG dimensions are invalid or too large");
  }
}

function scanPng(bytes: Uint8Array): void {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!startsWith(bytes, signature)) rejected("invalid PNG header");

  let offset = 8;
  let width = 0;
  let height = 0;
  let foundIend = false;
  while (offset + 12 <= bytes.length) {
    const length = ((bytes[offset] * 0x1000000) + (bytes[offset + 1] << 16) +
      (bytes[offset + 2] << 8) + bytes[offset + 3]) >>> 0;
    if (length > 16 * 1024 * 1024) rejected("PNG chunk is too large");
    const type = text(bytes.slice(offset + 4, offset + 8));
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) rejected("truncated PNG file");

    if (type === "IHDR" && offset === 8 && length === 13) {
      width = ((bytes[dataStart] << 24) >>> 0) + (bytes[dataStart + 1] << 16) +
        (bytes[dataStart + 2] << 8) + bytes[dataStart + 3];
      height = ((bytes[dataStart + 4] << 24) >>> 0) + (bytes[dataStart + 5] << 16) +
        (bytes[dataStart + 6] << 8) + bytes[dataStart + 7];
    }
    if (type === "IEND") {
      if (length !== 0) rejected("invalid PNG end chunk");
      foundIend = true;
      offset = dataEnd + 4;
      break;
    }
    offset = dataEnd + 4;
  }
  if (!foundIend) rejected("PNG is missing an end chunk");
  if (offset !== bytes.length) rejected("unexpected data after PNG end chunk");
  if (width < 1 || height < 1 || width > 10000 || height > 10000) {
    rejected("PNG dimensions are invalid or too large");
  }
}

function scanWebp(bytes: Uint8Array): void {
  if (!startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) ||
      !startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
    rejected("invalid WebP header");
  }
  const declaredSize = ((bytes[4]) | (bytes[5] << 8) | (bytes[6] << 16) | (bytes[7] << 24)) >>> 0;
  if (declaredSize + 8 !== bytes.length) rejected("invalid or truncated WebP file");

  let width = 0;
  let height = 0;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const chunk = text(bytes.slice(offset, offset + 4));
    const chunkSize = (bytes[offset + 4] | (bytes[offset + 5] << 8) |
      (bytes[offset + 6] << 16) | (bytes[offset + 7] << 24)) >>> 0;
    const dataStart = offset + 8;
    if (dataStart + chunkSize > bytes.length) rejected("truncated WebP chunk");

    if (chunk === "VP8X" && chunkSize >= 10) {
      width = 1 + (bytes[dataStart + 4] | (bytes[dataStart + 5] << 8) | (bytes[dataStart + 6] << 16));
      height = 1 + (bytes[dataStart + 7] | (bytes[dataStart + 8] << 8) | (bytes[dataStart + 9] << 16));
    } else if (chunk === "VP8 " && chunkSize >= 10) {
      if (startsWith(bytes, [0x9d, 0x01, 0x2a], dataStart + 3)) {
        width = (bytes[dataStart + 6] | (bytes[dataStart + 7] << 8)) & 0x3fff;
        height = (bytes[dataStart + 8] | (bytes[dataStart + 9] << 8)) & 0x3fff;
      }
    } else if (chunk === "VP8L" && chunkSize >= 5 && bytes[dataStart] === 0x2f) {
      const bits = bytes[dataStart + 1] | (bytes[dataStart + 2] << 8) |
        (bytes[dataStart + 3] << 16) | (bytes[dataStart + 4] << 24);
      width = 1 + (bits & 0x3fff);
      height = 1 + ((bits >>> 14) & 0x3fff);
    }
    offset = dataStart + chunkSize + (chunkSize % 2);
  }
  if ((width > 10000 || height > 10000) || (width === 0 && height === 0)) {
    rejected("WebP dimensions are invalid or too large");
  }
}

function scanGif(bytes: Uint8Array): void {
  if (!startsWith(bytes, [0x47, 0x49, 0x46, 0x38]) ||
      !([0x37, 0x39].includes(bytes[4]) && bytes[5] === 0x61)) {
    rejected("invalid GIF header");
  }
  if (bytes[bytes.length - 1] !== 0x3b) rejected("GIF is missing an end marker");
  const width = bytes[6] | (bytes[7] << 8);
  const height = bytes[8] | (bytes[9] << 8);
  if (width < 1 || height < 1 || width > 10000 || height > 10000) {
    rejected("GIF dimensions are invalid or too large");
  }
}

function scanPdf(bytes: Uint8Array): void {
  if (!startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    rejected("invalid PDF header");
  }
  if (!text(bytes.slice(Math.max(0, bytes.length - 4096))).includes("%%EOF")) {
    rejected("PDF is missing an end-of-file marker");
  }

  const ascii = text(bytes)
    .replace(/[\x00-\x08\x0e-\x1f]/g, "")
    .replace(/#([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\([nrtbf])/gi, "$1")
    .replace(/\s+/g, " ");
  const dangerousPdfPatterns = [
    /\/JavaScript\b/i,
    /\/JS\b/i,
    /\/OpenAction\b/i,
    /\/AA\b/i,
    /\/Launch\b/i,
    /\/EmbeddedFile\b/i,
    /\/EmbeddedFiles\b/i,
    /\/RichMedia\b/i,
    /\/XFA\b/i,
  ];
  for (const pattern of dangerousPdfPatterns) {
    if (pattern.test(ascii)) {
      rejected("PDF contains scripts, attachments, launch actions, or embedded active content");
    }
  }
  scanForHiddenExecutables(bytes);
}

export function scanUpload(contentType: string, bytes: Uint8Array): void {
  if (bytes.byteLength === 0) rejected("file is empty");

  switch (contentType) {
    case "image/jpeg":
      scanForHiddenExecutables(bytes);
      scanJpeg(bytes);
      break;
    case "image/png":
      scanForHiddenExecutables(bytes);
      scanPng(bytes);
      break;
    case "image/webp":
      scanForHiddenExecutables(bytes);
      scanWebp(bytes);
      break;
    case "image/gif":
      scanForHiddenExecutables(bytes);
      scanGif(bytes);
      break;
    case "application/pdf":
      scanPdf(bytes);
      break;
  }
}
