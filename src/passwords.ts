const PASSWORD_ITERATIONS = 100_000;

function base64Encode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64Decode(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

async function derivePasswordHash(password: string, salt: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: new Uint8Array(salt), iterations: PASSWORD_ITERATIONS },
    key,
    256,
  );
  return new Uint8Array(bits);
}

export async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derivePasswordHash(password, salt);
  return { passwordHash: base64Encode(hash), passwordSalt: base64Encode(salt) };
}

export async function verifyPassword(
  password: string,
  passwordHash: string | null,
  passwordSalt: string | null,
): Promise<boolean> {
  if (!passwordHash || !passwordSalt) return false;
  const expected = base64Decode(passwordHash);
  const actual = await derivePasswordHash(password, base64Decode(passwordSalt));
  if (expected.byteLength !== actual.byteLength) return false;
  let difference = 0;
  for (let index = 0; index < expected.byteLength; index += 1) {
    difference |= expected[index] ^ actual[index];
  }
  return difference === 0;
}
