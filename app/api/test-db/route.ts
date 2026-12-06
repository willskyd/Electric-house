import { DB_NAME as ELECTRIC_HOUSE_DB } from "@/lib/database";
import clientPromise from "@/lib/mongodb";
import { NextResponse } from "next/server";
import { resolveRequestSession } from "@/lib/auth-session";

export async function GET(request: Request) {
  try {
    const authSession = await resolveRequestSession(request);
    if (!authSession || authSession.source !== "env-admin") {
      return NextResponse.json({ message: "Admin authentication required" }, { status: 403 });
    }
    const client = await clientPromise();

    await client.db(ELECTRIC_HOUSE_DB).command({ ping: 1 });

    return NextResponse.json({
      success: true,
      message: "MongoDB connected successfully!",
    });
  } catch (error) {
    console.error("MongoDB connection error:", error);

    return NextResponse.json(
      {
        success: false,
        message: "MongoDB connection failed",
      },
      { status: 500 }
    );
  }
}
