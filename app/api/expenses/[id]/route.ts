import { NextResponse } from "next/server";
import { DB_NAME } from "@/lib/database";
import clientPromise from "@/lib/mongodb";
import { hasRole, resolveRequestSession } from "@/lib/auth-session";
import type { Document } from "mongodb";

export async function DELETE(request: Request, context: RouteContext<"/api/expenses/[id]">) {
  try {
    const session = await resolveRequestSession(request);
    if (!session) return NextResponse.json({ message: "Authentication required" }, { status: 401 });
    if (!hasRole(session, ["admin", "manager"])) return NextResponse.json({ message: "Only administrators and managers can void expenses" }, { status: 403 });
    const { id } = await context.params;
    const result = await (await clientPromise()).db(DB_NAME).collection<Document & { _id: string }>("expenses").updateOne({ id, workspaceId: "electric-house", voided: { $ne: true } }, { $set: { voided: true, voidedAt: new Date(), voidedByUserId: session.source === "staff" ? session.userId : "env-admin", voidedByRole: session.role }, $inc: { revision: 1 } });
    if (!result.matchedCount) return NextResponse.json({ message: "Expense was not found or was already voided" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (error) { console.error("Expense void failed:", error); return NextResponse.json({ message: "Expense could not be voided" }, { status: 500 }); }
}
