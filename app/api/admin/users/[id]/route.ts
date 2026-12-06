import { ObjectId } from "mongodb";
import { resolveRequestSession } from "@/lib/auth-session";
import { getAdminAuthConfiguration } from "@/lib/admin-auth";
import { hashPassword } from "@/lib/password";
import { DB_NAME } from "@/lib/database";
import clientPromise from "@/lib/mongodb";
import { NextResponse } from "next/server";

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

async function requireAdmin(request: Request) {
  const session = await resolveRequestSession(request);

  if (!session || session.role !== "admin" || session.source !== "env-admin") {
    return null;
  }

  return session;
}

async function getStaffId(id: string) {
  if (!ObjectId.isValid(id) || String(new ObjectId(id)) !== id) {
    return null;
  }

  return new ObjectId(id);
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!isSameOrigin(request)) {
    return NextResponse.json({ message: "Request origin is not allowed" }, { status: 403 });
  }

  const admin = await requireAdmin(request);
  if (!admin) {
    return NextResponse.json({ message: "Admin access is required" }, { status: 403 });
  }

  const { id } = await params;
  const staffId = await getStaffId(id);

  if (!staffId) {
    return NextResponse.json({ message: "Invalid staff account ID" }, { status: 400 });
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: "Request body must be valid JSON" }, { status: 400 });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ message: "Password details are invalid" }, { status: 400 });
  }

  const password = (body as Record<string, unknown>).password;

  if (typeof password !== "string" || password.length < 8 || password.length > 128) {
    return NextResponse.json(
      { message: "Password must be between 8 and 128 characters" },
      { status: 400 },
    );
  }

  try {
    const client = await clientPromise();
    const collection = client.db(DB_NAME).collection(COLLECTION);
    const configuredAdminEmail = getAdminAuthConfiguration().adminEmail.trim().toLowerCase();

    const existing = await collection.findOne({ _id: staffId });

    if (!existing) {
      return NextResponse.json({ message: "Staff account not found" }, { status: 404 });
    }

    const email = String(existing.email || "").trim().toLowerCase();

    if (
      existing.role !== "manager" &&
      existing.role !== "salesperson"
    ) {
      return NextResponse.json({ message: "This account cannot be reset here" }, { status: 403 });
    }

    if (email === configuredAdminEmail || email === admin.email.toLowerCase()) {
      return NextResponse.json({ message: "The permanent Admin account is protected" }, { status: 403 });
    }

    const passwordHash = await hashPassword(password);

    const result = await collection.updateOne(
      {
        _id: staffId,
        role: { $in: ["manager", "salesperson"] },
        email: { $nin: [configuredAdminEmail, admin.email.toLowerCase()] },
      },
      {
        $set: { passwordHash, updatedAt: new Date() },
        $inc: { sessionVersion: 1 },
      },
    );

    if (result.matchedCount !== 1) {
      return NextResponse.json({ message: "Staff account could not be updated" }, { status: 409 });
    }

    return NextResponse.json({ message: "Staff password reset successfully. Their previous sessions are now invalid." });
  } catch (error) {
    console.error("Could not reset staff password:", error);
    return NextResponse.json({ message: "Could not reset staff password" }, { status: 500 });
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!isSameOrigin(request)) {
    return NextResponse.json({ message: "Request origin is not allowed" }, { status: 403 });
  }

  const admin = await requireAdmin(request);
  if (!admin) {
    return NextResponse.json({ message: "Admin access is required" }, { status: 403 });
  }

  const { id } = await params;
  const staffId = await getStaffId(id);

  if (!staffId) {
    return NextResponse.json({ message: "Invalid staff account ID" }, { status: 400 });
  }

  try {
    const client = await clientPromise();
    const collection = client.db(DB_NAME).collection(COLLECTION);
    const configuredAdminEmail = getAdminAuthConfiguration().adminEmail.trim().toLowerCase();

    const existing = await collection.findOne({ _id: staffId });

    if (!existing) {
      return NextResponse.json({ message: "Staff account not found" }, { status: 404 });
    }

    const email = String(existing.email || "").trim().toLowerCase();

    if (
      existing.role !== "manager" &&
      existing.role !== "salesperson"
    ) {
      return NextResponse.json({ message: "This account cannot be deleted" }, { status: 403 });
    }

    if (email === configuredAdminEmail || email === admin.email.toLowerCase()) {
      return NextResponse.json({ message: "The permanent Admin account is protected" }, { status: 403 });
    }

    const result = await collection.deleteOne({
      _id: staffId,
      role: { $in: ["manager", "salesperson"] },
      email: { $nin: [configuredAdminEmail, admin.email.toLowerCase()] },
    });

    if (result.deletedCount !== 1) {
      return NextResponse.json({ message: "Staff account could not be deleted" }, { status: 409 });
    }

    return NextResponse.json({ message: "Staff account deleted. Historical business records were not changed." });
  } catch (error) {
    console.error("Could not delete staff account:", error);
    return NextResponse.json({ message: "Could not delete staff account" }, { status: 500 });
  }
}
