import { NextResponse } from "next/server";
import { DB_NAME } from "@/lib/database";
import clientPromise from "@/lib/mongodb";
import { hasRole, resolveRequestSession } from "@/lib/auth-session";
import { applyStockDelta, isTransactionUnavailable, readLowStockThreshold, recordStockMovement, type InventoryProduct } from "@/lib/inventory";
import type { Document } from "mongodb";

export async function PATCH(request: Request, context: RouteContext<"/api/procurement/[id]">) {
  try {
    const auth = await resolveRequestSession(request);
    if (!auth) return NextResponse.json({ message: "Authentication required" }, { status: 401 });
    if (!hasRole(auth, ["admin", "manager"])) return NextResponse.json({ message: "Only administrators and managers can complete procurement orders" }, { status: 403 });
    const { id } = await context.params, body = await request.json() as Record<string, unknown>;
    if (body.status !== "Completed") return NextResponse.json({ message: "Only fully paid orders can be completed" }, { status: 400 });
    const client = await clientPromise(), db = client.db(DB_NAME), orders = db.collection<Document & { _id: string }>("procurementOrders");
    const session = client.startSession(); let result: Document | null = null;
    try {
      await session.withTransaction(async () => {
        const order = await orders.findOne({ _id: id, workspaceId: "electric-house" }, { session });
        if (!order) throw new Error("Procurement order was not found");
        if (order.status === "Completed") { result = order; return; }
        if (Number(order.totalPaidMinor) !== Number(order.amountMinor)) throw new Error("The full procurement amount must be paid before completion");
        const products = db.collection<InventoryProduct>("products"), product = await products.findOne({ id: order.productId }, { session });
        if (!product) throw new Error("The stock item no longer exists");
        const threshold = await readLowStockThreshold(db, session), at = new Date();
        await applyStockDelta(products, product, Number(order.quantity), threshold, session);
        await recordStockMovement(db, session, { id: `procurement:${id}:complete:${order.productId}`, productId: Number(order.productId), delta: Number(order.quantity), type: "procurement-receipt", sourceId: id, at, description: `Received ${order.quantity} units for procurement order ${id}` });
        const updated = await orders.findOneAndUpdate({ _id: id, revision: order.revision ?? 1, status: { $ne: "Completed" }, amountMinor: order.amountMinor, totalPaidMinor: order.amountMinor }, { $set: { status: "Completed", completedAt: at, completedByUserId: auth.source === "staff" ? auth.userId : "env-admin", completedByRole: auth.role }, $inc: { revision: 1 } }, { returnDocument: "after", session });
        if (!updated) throw new Error("Procurement order changed while completing; reload and retry");
        result = updated;
      }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
    } finally { await session.endSession(); }
    if (!result) throw new Error("Order completion was not confirmed");
    const completedOrder = result as Record<string, unknown>;
    const { _id, requestHash, ...order } = completedOrder;
    return NextResponse.json(order);
  } catch (error) {
    if (isTransactionUnavailable(error)) return NextResponse.json({ message: "Procurement completion needs database transaction support; no stock changes were applied" }, { status: 503 });
    const message = error instanceof Error ? error.message : "Procurement order could not be completed";
    return NextResponse.json({ message }, { status: /not found/i.test(message) ? 404 : /must be paid/i.test(message) ? 409 : 500 });
  }
}
