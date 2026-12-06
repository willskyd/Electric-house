import { resolveRequestSession } from "@/lib/auth-session";
import { hashPassword } from "@/lib/password";
import { DB_NAME } from "@/lib/database";
import clientPromise from "@/lib/mongodb";
import { NextRequest, NextResponse } from "next/server";

const COLLECTION = "users";

function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");

  if (!origin || !host) return false;

  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

async function requireAdmin(request: NextRequest) {
  const session = await resolveRequestSession(request);

  if (!session || session.role !== "admin" || session.source !== "env-admin") {
    return null;
  }

  return session;
}

export async function GET(request: NextRequest) {
  const admin = await requireAdmin(request);

  if (!admin) {
    return NextResponse.json({ message: "Admin access is required" }, { status: 403 });
  }

  try {
    const client = await clientPromise();
    const users = await client
      .db(DB_NAME)
      .collection(COLLECTION)
      .find(
        {},
        {
          projection: {
            passwordHash: 0,
          },
        },
      )
      .sort({ createdAt: -1 })
      .toArray();

    return NextResponse.json({
      users: users.map(({ _id, ...user }) => ({
        ...user,
        id: String(_id),
      })),
    });
  } catch (error) {
    console.error("Could not list staff accounts:", error);
    return NextResponse.json({ message: "Could not load staff accounts" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) {
    return NextResponse.json({ message: "Request origin is not allowed" }, { status: 403 });
  }

  const admin = await requireAdmin(request);

  if (!admin) {
    return NextResponse.json({ message: "Admin access is required" }, { status: 403 });
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: "Request body must be valid JSON" }, { status: 400 });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ message: "Account details are invalid" }, { status: 400 });
  }

  const input = body as Record<string, unknown>;
  const fullName = typeof input.fullName === "string" ? input.fullName.trim() : "";
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  const password = typeof input.password === "string" ? input.password : "";
  const role = input.role;

  if (!fullName || fullName.length > 120) {
    return NextResponse.json({ message: "Enter a valid name (maximum 120 characters)" }, { status: 400 });
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return NextResponse.json({ message: "Enter a valid email address" }, { status: 400 });
  }

  if (password.length < 8 || password.length > 128) {
    return NextResponse.json({ message: "Password must be between 8 and 128 characters" }, { status: 400 });
  }

  if (role !== "manager" && role !== "salesperson") {
    return NextResponse.json({ message: "Choose manager or salesperson" }, { status: 400 });
  }

  try {
    const client = await clientPromise();
    const collection = client.db(DB_NAME).collection(COLLECTION);

    await collection.createIndex({ email: 1 }, { unique: true, name: "users_email_unique" });

    const passwordHash = await hashPassword(password);
    const now = new Date();

    const newUser = {
      fullName,
      email,
      passwordHash,
      role,
      status: "active",
      sessionVersion: 0,
      createdAt: now,
      updatedAt: now,
      createdBy: admin.email,
    };

    const result = await collection.insertOne(newUser);

    return NextResponse.json(
      {
        user: {
          id: String(result.insertedId),
          fullName,
          email,
          role,
          status: "active",
          createdAt: now,
          updatedAt: now,
        },
      },
      { status: 201 },
    );
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === 11000
    ) {
      return NextResponse.json({ message: "An account with this email already exists" }, { status: 409 });
    }

    console.error("Could not create staff account:", error);
    return NextResponse.json({ message: "Could not create staff account" }, { status: 500 });
  }
}
