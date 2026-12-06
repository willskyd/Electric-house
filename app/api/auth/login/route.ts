import {
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_MAX_AGE,
  createAdminSession,
  createStaffSession,
  getAdminAuthConfiguration,
  safeStringEqual,
} from "@/lib/admin-auth";
import { verifyPassword } from "@/lib/password";
import { DB_NAME } from "@/lib/database";
import clientPromise from "@/lib/mongodb";
import { NextResponse } from "next/server";

function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!host) return false;
  if (!origin) return true;

  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function setSessionCookie(response: NextResponse, token: string) {
  response.cookies.set(ADMIN_SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: ADMIN_SESSION_MAX_AGE,
  });
}

export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return NextResponse.json(
      { message: "Sign-in request origin is not allowed" },
      { status: 403 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { message: "Request body must be valid JSON" },
      { status: 400 },
    );
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json(
      { message: "Sign-in details are invalid" },
      { status: 400 },
    );
  }

  const input = body as Record<string, unknown>;
  const identifier =
    typeof input.identifier === "string"
      ? input.identifier.trim().toLowerCase()
      : "";
  const password = typeof input.password === "string" ? input.password : "";

  if (!identifier || !password || identifier.length > 254 || password.length > 128) {
    return NextResponse.json(
      { message: "Enter your email and password" },
      { status: 400 },
    );
  }

  const configuration = getAdminAuthConfiguration();

  if (configuration.missingVariables.includes("JWT_SECRET (at least 32 characters)")) {
    return NextResponse.json(
      { message: "Authentication is not configured on this server" },
      { status: 503 },
    );
  }

  try {
    const adminEmail = configuration.adminEmail.trim().toLowerCase();

    if (
      adminEmail &&
      configuration.adminPassword &&
      safeStringEqual(identifier, adminEmail) &&
      safeStringEqual(password, configuration.adminPassword)
    ) {
      const response = NextResponse.json({
        authenticated: true,
        email: adminEmail,
        role: "admin",
      });

      setSessionCookie(response, createAdminSession(adminEmail));
      return response;
    }

    const client = await clientPromise();
    const user = await client
      .db(DB_NAME)
      .collection<{
        _id: import("mongodb").ObjectId;
        fullName: string;
        email: string;
        passwordHash: string;
        role: "manager" | "salesperson";
        status: "active" | "disabled";
        sessionVersion?: number;
      }>("users")
      .findOne({ email: identifier });

    if (
      !user ||
      user.status !== "active" ||
      (user.role !== "manager" && user.role !== "salesperson") ||
      !(await verifyPassword(password, user.passwordHash))
    ) {
      return NextResponse.json(
        { message: "Email or password is incorrect" },
        { status: 401 },
      );
    }

    const sessionVersion = Number.isSafeInteger(user.sessionVersion)
      ? user.sessionVersion!
      : 0;

    const response = NextResponse.json({
      authenticated: true,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      userId: String(user._id),
    });

    setSessionCookie(
      response,
      createStaffSession(
        String(user._id),
        user.email,
        user.role,
        sessionVersion,
      ),
    );

    return response;
  } catch (error) {
    console.error("Sign-in failed:", error);
    return NextResponse.json(
      { message: "Sign-in is temporarily unavailable" },
      { status: 500 },
    );
  }
}
