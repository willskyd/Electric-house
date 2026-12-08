import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { DB_NAME } from "@/lib/database";
import clientPromise from "@/lib/mongodb";
import { hasRole, resolveRequestSession } from "@/lib/auth-session";
import type { InventoryProduct } from "@/lib/inventory";
import type { Document } from "mongodb";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const WORKSPACE_ID = "electric-house";
const allowed = ["admin", "manager"] as const;

export async function GET(request: Request) {
  try {
    const session = await resolveRequestSession(request);
    if (!session) return NextResponse.json({ message: "Authentication required" }, { status: 401 });
    if (!hasRole(session, ["admin", "manager", "salesperson"])) return NextResponse.json({ message: "Access denied" }, { status: 403 });
    const orders = await (await clientPromise()).db(DB_NAME).collection<Document & { _id: string }>("procurementOrders").find({ workspaceId: WORKSPACE_ID }).sort({ createdAt: -1 }).limit(500).toArray();
    return NextResponse.json(orders.map(({ _id, requestHash, ...order }) => order));
  } catch (error) { console.error("Procurement list failed:", error); return NextResponse.json({ message: "Procurement orders could not be loaded" }, { status: 500 }); }
}

export async function POST(request: Request) {
  try {
    const session = await resolveRequestSession(request);
    if (!session) return NextResponse.json({ message: "Authentication required" }, { status: 401 });
    if (!hasRole(session, allowed)) return NextResponse.json({ message: "Only administrators and managers can create procurement orders" }, { status: 403 });
    const body = await request.json() as Record<string, unknown>;
    const id = body.operationId;
    if (typeof id !== "string" || !UUID.test(id)) return NextResponse.json({ message: "Procurement order ID is invalid" }, { status: 400 });
    if (!Number.isSafeInteger(body.productId) || Number(body.productId) <= 0) return NextResponse.json({ message: "Choose a valid stock item" }, { status: 400 });
    const productId = Number(body.productId);
    if (typeof body.quantity !== "number" || !Number.isFinite(body.quantity) || body.quantity <= 0 || body.quantity > 1_000_000 || Math.abs(body.quantity * 1000 - Math.round(body.quantity * 1000)) > 0.000001) return NextResponse.json({ message: "Quantity must be greater than zero and use up to three decimal places" }, { status: 400 });
    if (!Number.isSafeInteger(body.amountMinor) || Number(body.amountMinor) <= 0) return NextResponse.json({ message: "Total procurement amount must be greater than zero" }, { status: 400 });
    const client = await clientPromise(), db = client.db(DB_NAME), orders = db.collection<Document & { _id: string }>("procurementOrders");
    const product = await db.collection<InventoryProduct>("products").findOne({ id: productId });
    if (!product || String(product.status ?? "").toLowerCase() === "discontinued") return NextResponse.json({ message: "Selected item is unavailable" }, { status: 409 });
    const core = { productId: product.id, itemName: String(product.name), sku: String(product.sku ?? product.model ?? ""), quantity: body.quantity, amountMinor: Number(body.amountMinor) };
    const requestHash = createHash("sha256").update(JSON.stringify(core)).digest("hex");
    const prior = await orders.findOne({ _id: id });
    if (prior) { if (prior.requestHash !== requestHash) return NextResponse.json({ message: "Order ID was used for different details" }, { status: 409 }); const { _id, requestHash: _hash, ...saved } = prior; return NextResponse.json(saved); }
    const record = { _id: id, id, ...core, payments: [], totalPaidMinor: 0, outstandingMinor: core.amountMinor, status: "Pending", createdAt: new Date(), workspaceId: WORKSPACE_ID, createdByUserId: session.source === "staff" ? session.userId : "env-admin", createdByEmail: session.email, createdByRole: session.role, requestHash, revision: 1 };
    await orders.insertOne(record);
    const { _id, requestHash: _hash, ...saved } = record;
    return NextResponse.json(saved, { status: 201 });
  } catch (error) { console.error("Procurement order save failed:", error); return NextResponse.json({ message: "Procurement order could not be saved" }, { status: 500 }); }
}

