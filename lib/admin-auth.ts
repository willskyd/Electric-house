import { createHmac, timingSafeEqual } from "node:crypto";

export const ADMIN_SESSION_COOKIE = "electric-house-session";
const SESSION_TTL_SECONDS = 60 * 60 * 8;

export type AdminAuthConfiguration = {
  adminEmail: string;
  adminPassword: string;
  missingVariables: string[];
};

export type SessionPayload =
  | {
      source: "env-admin";
      email: string;
      role: "admin";
      expiresAt: number;
    }
  | {
      source: "staff";
      userId: string;
      email: string;
      role: "manager" | "salesperson";
      sessionVersion: number;
      expiresAt: number;
    };

export function getAdminAuthConfiguration(): AdminAuthConfiguration {
  const isProduction = process.env.NODE_ENV === "production";
  const adminEmail =
    process.env.ELECTRIC_HOUSE_ADMIN_EMAIL ??
    (isProduction ? "" : "electrichouse.com");
  const adminPassword =
    process.env.ELECTRIC_HOUSE_ADMIN_PASSWORD ??
    (isProduction ? "" : "Electric123");
  const jwtSecret = process.env.JWT_SECRET;
  const missingVariables: string[] = [];

  if (!adminEmail.trim()) missingVariables.push("ELECTRIC_HOUSE_ADMIN_EMAIL");
  if (!adminPassword) missingVariables.push("ELECTRIC_HOUSE_ADMIN_PASSWORD");
  if (!jwtSecret || jwtSecret.length < 32) {
    missingVariables.push("JWT_SECRET (at least 32 characters)");
  }

  return { adminEmail, adminPassword, missingVariables };
}

export function adminAuthConfigurationMessage(
  missingVariables: string[],
): string {
  return `Admin sign-in is not configured on this server. Configure: ${missingVariables.join(", ")}`;
}

function getSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("JWT_SECRET must be configured with at least 32 characters");
  }
  return secret;
}

function sign(value: string): Buffer {
  return createHmac("sha256", getSecret()).update(value).digest();
}

function encodeSession(payload: SessionPayload): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${encoded}.${sign(encoded).toString("base64url")}`;
}

export function createAdminSession(email: string, now = Date.now()): string {
  return encodeSession({
    source: "env-admin",
    email,
    role: "admin",
    expiresAt: Math.floor(now / 1000) + SESSION_TTL_SECONDS,
  });
}

export function createStaffSession(
  userId: string,
  email: string,
  role: "manager" | "salesperson",
  sessionVersion: number,
  now = Date.now(),
): string {
  if (!/^[a-f\d]{24}$/i.test(userId)) {
    throw new Error("Invalid staff user ID");
  }
  if (!Number.isSafeInteger(sessionVersion) || sessionVersion < 0) {
    throw new Error("Invalid staff session version");
  }

  return encodeSession({
    source: "staff",
    userId,
    email,
    role,
    sessionVersion,
    expiresAt: Math.floor(now / 1000) + SESSION_TTL_SECONDS,
  });
}

export function readSession(
  token: string | undefined,
  now = Date.now(),
): SessionPayload | null {
  if (!token) return null;

  const [encoded, signature, extra] = token.split(".");
  if (!encoded || !signature || extra !== undefined) return null;

  try {
    const actual = Buffer.from(signature, "base64url");
    const expected = sign(encoded);

    if (
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      return null;
    }

    const payload: unknown = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    );

    if (
      typeof payload !== "object" ||
      payload === null ||
      !("email" in payload) ||
      typeof payload.email !== "string" ||
      !payload.email ||
      !("expiresAt" in payload) ||
      typeof payload.expiresAt !== "number" ||
      !Number.isSafeInteger(payload.expiresAt) ||
      payload.expiresAt <= Math.floor(now / 1000)
    ) {
      return null;
    }

    if (
      "source" in payload &&
      payload.source === "env-admin" &&
      "role" in payload &&
      payload.role === "admin"
    ) {
      return payload as SessionPayload;
    }

    if (
      "source" in payload &&
      payload.source === "staff" &&
      "userId" in payload &&
      typeof payload.userId === "string" &&
      /^[a-f\d]{24}$/i.test(payload.userId) &&
      "role" in payload &&
      (payload.role === "manager" || payload.role === "salesperson") &&
      "sessionVersion" in payload &&
      typeof payload.sessionVersion === "number" &&
      Number.isSafeInteger(payload.sessionVersion) &&
      payload.sessionVersion >= 0
    ) {
      return payload as SessionPayload;
    }

    return null;
  } catch {
    return null;
  }
}

// Kept temporarily for compatibility with the existing auth routes.
export function readAdminSession(
  token: string | undefined,
  now = Date.now(),
): SessionPayload | null {
  return readSession(token, now);
}

export const ADMIN_SESSION_MAX_AGE = SESSION_TTL_SECONDS;

export function safeStringEqual(left: string, right: string): boolean {
  const leftDigest = createHmac("sha256", "electric-house-login-compare")
    .update(left)
    .digest();
  const rightDigest = createHmac("sha256", "electric-house-login-compare")
    .update(right)
    .digest();

  return timingSafeEqual(leftDigest, rightDigest);
}
