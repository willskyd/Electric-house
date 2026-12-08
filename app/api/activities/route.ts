import { DB_NAME as ELECTRIC_HOUSE_DB } from "@/lib/database";
import { createHash } from "node:crypto";
import clientPromise from "@/lib/mongodb";
import { NextResponse } from "next/server";
import { hasRole, resolveRequestSession } from "@/lib/auth-session";

const DB_NAME = ELECTRIC_HOUSE_DB;
const COLLECTION = "activities";
const WORKSPACE_ID = "electric-house";
const ACTIVITY_SCOPE = {
  $or: [
    { workspaceId: WORKSPACE_ID },
    {
      workspaceId: { $exists: false },
      time: { $not: /^Jun(?:e)?\b/i },
    },
  ],
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// GET all activities
export async function GET(request: Request) {
  try {
    const authSession = await resolveRequestSession(request);
    if (!authSession) return NextResponse.json({ message: "Authentication required" }, { status: 401 });
    if (!hasRole(authSession, ["admin", "manager", "salesperson"])) {
      return NextResponse.json({ message: "You do not have permission to view activities" }, { status: 403 });
    }
    const client = await clientPromise();
    const db = client.db(DB_NAME);
    const collection = db.collection(COLLECTION);

    const ownershipFilter = authSession.source === "staff"
      ? { createdByUserId: authSession.userId }
      : {};
    const activities = await collection
      .find({ $and: [ACTIVITY_SCOPE, ownershipFilter] })
      .sort({ id: -1 })
      .toArray();

    return NextResponse.json(activities);
  } catch (error) {
    console.error("Failed to load activities:", error);

    return NextResponse.json(
      { message: "Failed to load activities" },
      { status: 500 }
    );
  }
}

// POST a new activity
export async function POST(request: Request) {
  try {
    const authSession = await resolveRequestSession(request);
    if (!authSession) return NextResponse.json({ message: "Authentication required" }, { status: 401 });
    if (!hasRole(authSession, ["admin", "manager", "salesperson"])) {
      return NextResponse.json({ message: "You do not have permission to create activities" }, { status: 403 });
    }

    const body = await request.json();

    const operationId =
      typeof body.operationId === "string" ? body.operationId : "";

    if (!UUID_PATTERN.test(operationId)) {
      return NextResponse.json(
        { message: "A valid activity operation ID is required" },
        { status: 400 }
      );
    }

    const text = String(body.text || "").trim();

    const detail = body.detail
      ? String(body.detail).trim()
      : undefined;

    const time = String(body.time || "").trim();

    if (!text || !time) {
      return NextResponse.json(
        { message: "Activity text and time are required" },
        { status: 400 }
      );
    }

    const client = await clientPromise();
    const db = client.db(DB_NAME);
    const collection = db.collection(COLLECTION);

    const requestHash = createHash("sha256")
      .update(
        JSON.stringify({
          text,
          detail: detail ?? "",
          time,
        })
      )
      .digest("hex");

    const existing = await collection.findOne({ _id: operationId });

    if (existing) {
      if (authSession.source === "staff" && existing.createdByUserId !== authSession.userId) {
        return NextResponse.json({ message: "You do not have permission to access this activity" }, { status: 403 });
      }
      if (existing.requestHash !== requestHash) {
        return NextResponse.json(
          {
            message:
              "Activity operation ID was used for different details",
          },
          { status: 409 }
        );
      }

      const { _id, requestHash: savedHash, ...publicActivity } = existing;

      return NextResponse.json(publicActivity);
    }

    const activity = {
      _id: operationId,
      id: Number.parseInt(
        operationId.replaceAll("-", "").slice(0, 12),
        16
      ),
      text,
      ...(detail ? { detail } : {}),
      time,
      workspaceId: WORKSPACE_ID,
      read: false,
      createdByEmail: authSession.email,
      createdByRole: authSession.role,
      ...(authSession.source === "staff" ? { createdByUserId: authSession.userId } : {}),
      requestHash,
    };

    await collection.insertOne(activity);

    const {
      _id,
      requestHash: savedHash,
      ...publicActivity
    } = activity;

    return NextResponse.json(publicActivity, { status: 201 });
  } catch (error) {
    console.error("Failed to create activity:", error);

    return NextResponse.json(
      { message: "Failed to create activity" },
      { status: 500 }
    );
  }
}