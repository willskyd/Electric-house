import { resolveRequestSession } from "@/lib/auth-session";
import { NextRequest, NextResponse } from "next/server";

export async function GET(request: NextRequest) {
  try {
    const session = await resolveRequestSession(request);

    if (!session) {
      return NextResponse.json({ authenticated: false });
    }

    return NextResponse.json({
      authenticated: true,
      email: session.email,
      role: session.role,
      ...(session.source === "staff" ? { userId: session.userId } : {}),
    });
  } catch (error) {
    console.error("Could not verify session:", error);
    return NextResponse.json(
      { message: "Session verification is unavailable" },
      { status: 500 },
    );
  }
}
