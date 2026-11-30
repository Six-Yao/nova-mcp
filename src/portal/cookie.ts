import {
  constantTimeEqual,
  decryptSecret,
  deriveKey,
  encryptSecret,
  hmacToken,
  type Clock,
  type PortalSession,
} from "../core/api.js";

interface CookiePayload {
  u: string;
  i: number;
  e: number;
}

export class PortalCookieCodec {
  private readonly encryptionKey: Buffer;
  private readonly signingKey: Buffer;

  constructor(
    key: Buffer,
    private readonly clock: Clock,
  ) {
    this.encryptionKey = deriveKey(key, "portal-cookie-encryption");
    this.signingKey = deriveKey(key, "portal-cookie-signature");
  }

  encode(userId: string, ttlSeconds: number): string {
    const now = this.clock.now();
    const payload: CookiePayload = {
      u: userId,
      i: Math.floor(now.getTime() / 1000),
      e: Math.floor(now.getTime() / 1000) + ttlSeconds,
    };
    const sealed = encryptSecret(
      this.encryptionKey,
      JSON.stringify(payload),
      "nova-portal-cookie-v1",
    );
    return `${sealed}.${hmacToken(this.signingKey, sealed)}`;
  }

  decode(value: string | undefined): PortalSession | null {
    if (!value) return null;
    const separator = value.lastIndexOf(".");
    if (separator <= 0) return null;
    const sealed = value.slice(0, separator);
    const signature = value.slice(separator + 1);
    if (!constantTimeEqual(hmacToken(this.signingKey, sealed), signature)) return null;
    try {
      const payload = JSON.parse(
        decryptSecret(
          this.encryptionKey,
          sealed,
          "nova-portal-cookie-v1",
        ),
      ) as Partial<CookiePayload>;
      if (
        typeof payload.u !== "string" ||
        typeof payload.i !== "number" ||
        typeof payload.e !== "number"
      ) {
        return null;
      }
      const nowSeconds = Math.floor(this.clock.now().getTime() / 1000);
      if (payload.e <= nowSeconds || payload.i > nowSeconds + 60) return null;
      return {
        userId: payload.u,
        issuedAt: new Date(payload.i * 1000),
        expiresAt: new Date(payload.e * 1000),
      };
    } catch {
      return null;
    }
  }
}
