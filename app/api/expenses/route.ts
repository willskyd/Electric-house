import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { DB_NAME } from "@/lib/database";
import clientPromise from "@/lib/mongodb";
import { hasRole, resolveRequestSession } from "@/lib/auth-session";
import type { Document } from "mongodb";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const WORKSPACE_ID = "electric-house";
const COLLECTION = "expenses";

export async function GET(request: Request) {
  try {
    const session = await resolveRequestSession(request);
    if (!session) return NextResponse.json({ message: "Authentication required" }, { status: 401 });
    if (!hasRole(session, ["admin", "manager", "salesperson"])) return NextResponse.json({ message: "Access denied" }, { status: 403 });
    const url = new URL(request.url);
    const clauses: Record<string, unknown>[] = [{ workspaceId: WORKSPACE_ID }, { voided: { $ne: true } }];
    if (session.role === "salesperson") clauses.push({ createdByUserId: session.userId });
    const from = url.searchParams.get("from"), to = url.searchParams.get("to");
    if (from) { const date = new Date(from); if (Number.isNaN(date.getTime())) return NextResponse.json({ message: "Invalid start date" }, { status: 400 }); clauses.push({ expenseAt: { $gte: date } }); }
    if (to) { const date = new Date(to); if (Number.isNaN(date.getTime())) return NextResponse.json({ message: "Invalid end date" }, { status: 400 }); clauses.push({ expenseAt: { $lt: date } }); }
    const records = await (await clientPromise()).db(DB_NAME).collection(COLLECTION).find({ $and: clauses }).sort({ expenseAt: -1 }).limit(1000).toArray();
    return NextResponse.json(records.map(({ _id, requestHash, ...record }) => record));
  } catch (error) { console.error("Expense list failed:", error); return NextResponse.json({ message: "Expenses could not be loaded" }, { status: 500 }); }
}

export async function POST(request: Request) {
  try {
    const session = await resolveRequestSession(request);
    if (!session) return NextResponse.json({ message: "Authentication required" }, { status: 401 });
    if (!hasRole(session, ["admin", "manager", "salesperson"])) return NextResponse.json({ message: "Access denied" }, { status: 403 });
    const body = await request.json() as Record<string, unknown>;
    const id = body.operationId;
    if (typeof id !== "string" || !UUID.test(id)) return NextResponse.json({ message: "Expense operation ID is invalid" }, { status: 400 });
    if (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 120) return NextResponse.json({ message: "Enter the name of the person who made the expense" }, { status: 400 });
    if (typeof body.description !== "string" || !body.description.trim() || body.description.trim().length > 2000) return NextResponse.json({ message: "Enter an expense description" }, { status: 400 });
    if (!Number.isSafeInteger(body.amountMinor) || Number(body.amountMinor) <= 0) return NextResponse.json({ message: "Expense amount must be greater than zero" }, { status: 400 });
    const expenseAt = body.expenseDate ? new Date(String(body.expenseDate)) : new Date();
    if (Number.isNaN(expenseAt.getTime())) return NextResponse.json({ message: "Expense date is invalid" }, { status: 400 });
    if (body.entryType !== undefined && !["expense", "opening-cash"].includes(String(body.entryType))) {
      return NextResponse.json({ message: "Expense entry type is invalid" }, { status: 400 });
    }
    const entryType = body.entryType === "opening-cash" ? "opening-cash" : "expense";
    const core = { name: body.name.trim(), description: body.description.trim(), amountMinor: Number(body.amountMinor), paymentMethod: body.paymentMethod === "transfer" ? "transfer" : "cash", entryType, expenseAt };
    const requestHash = createHash("sha256").update(JSON.stringify({ ...core, expenseAt: expenseAt.toISOString() })).digest("hex");
    const collection = (await clientPromise()).db(DB_NAME).collection<Document & { _id: string }>(COLLECTION);
    const prior = await collection.findOne({ _id: id });
    if (prior) {
      if (prior.requestHash !== requestHash) return NextResponse.json({ message: "This operation ID was already used for different expense details" }, { status: 409 });
      const { _id, requestHash: _hash, ...record } = prior;
      return NextResponse.json(record);
    }
    if (entryType === "opening-cash") {
      const dayStart = new Date(expenseAt);
      dayStart.setHours(0, 0, 0, 0);
      const dayEnd = new Date(dayStart);
      dayEnd.setDate(dayEnd.getDate() + 1);
      const existingOpeningCash = await collection.findOne({
        workspaceId: WORKSPACE_ID,
        entryType: "opening-cash",
        expenseAt: { $gte: dayStart, $lt: dayEnd },
        voided: { $ne: true },
      });
      if (existingOpeningCash) {
        return NextResponse.json({ message: "Opening Cash has already been recorded for this date" }, { status: 409 });
      }
    }
    const record = { _id: id, id, ...core, createdAt: new Date(), workspaceId: WORKSPACE_ID, createdByUserId: session.source === "staff" ? session.userId : "env-admin", createdByEmail: session.email, createdByRole: session.role, requestHash, revision: 1, syncStatus: "Synced" };
    await collection.insertOne(record);
    const { _id, requestHash: _hash, ...saved } = record;
    return NextResponse.json(saved, { status: 201 });
  } catch (error) { console.error("Expense save failed:", error); return NextResponse.json({ message: "Expense could not be saved" }, { status: 500 }); }
}
