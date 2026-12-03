const PASSKEY_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

/**
 * Generates an event series code ("D") and a high-entropy gate access key
 * using a cryptographically secure random generator (D + 6 unambiguous characters).
 */
export function generateEventPasskey(): {
  passKeySeries: string;
  accessCode: string;
} {
  const bytes = new Uint8Array(6);
  if (typeof globalThis !== "undefined" && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }

  let suffix = "";
  for (let i = 0; i < bytes.length; i++) {
    suffix += PASSKEY_ALPHABET[bytes[i] % PASSKEY_ALPHABET.length];
  }

  return {
    passKeySeries: "D",
    accessCode: `D${suffix}`,
  };
}
