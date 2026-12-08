import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { DB_NAME } from "@/lib/database";
import clientPromise from "@/lib/mongodb";
import { hasRole, resolveRequestSession } from "@/lib/auth-session";
import type { Document } from "mongodb";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export async function POST(request: Request, context: RouteContext<"/api/procurement/[id]/payments">) {
  try {
    const session = await resolveRequestSession(request);
    if (!session) return NextResponse.json({ message: "Authentication required" }, { status: 401 });
    if (!hasRole(session, ["admin", "manager"])) return NextResponse.json({ message: "Only administrators and managers can record procurement payments" }, { status: 403 });
    const { id } = await context.params, body = await request.json() as Record<string, unknown>;
    if (typeof body.paymentId !== "string" || !UUID.test(body.paymentId)) return NextResponse.json({ message: "Payment ID is invalid" }, { status: 400 });
    if (!Number.isSafeInteger(body.amountMinor) || Number(body.amountMinor) <= 0) return NextResponse.json({ message: "Payment must be greater than zero" }, { status: 400 });
    const client = await clientPromise(), orders = client.db(DB_NAME).collection<Document & { _id: string }>("procurementOrders"), payments = client.db(DB_NAME).collection<Document & { _id: string }>("procurementPayments");
    const amountMinor = Number(body.amountMinor), requestHash = createHash("sha256").update(JSON.stringify({ orderId: id, amountMinor })).digest("hex");
    const current = await orders.findOne({ _id: id, workspaceId: "electric-house" });
    if (!current) return NextResponse.json({ message: "Procurement order was not found" }, { status: 404 });
    const duplicate = await payments.findOne({ _id: body.paymentId });
    if (duplicate) {
      if (duplicate.requestHash !== requestHash) return NextResponse.json({ message: "Payment ID was already used for another payment" }, { status: 409 });
      const { _id: _duplicateOrderId, requestHash: _orderHash, ...publicOrder } = current;
      const { _id: _duplicatePaymentId, requestHash: _paymentHash, ...publicPayment } = duplicate;
      return NextResponse.json({ order: publicOrder, payment: publicPayment });
    }
    if (current.status === "Completed") return NextResponse.json({ message: "Completed orders cannot accept payments" }, { status: 409 });
    const outstanding = Number(current.amountMinor) - Number(current.totalPaidMinor ?? 0);
    if (amountMinor > outstanding) return NextResponse.json({ message: "Payment exceeds the outstanding balance" }, { status: 400 });
    const payment = { _id: body.paymentId, id: body.paymentId, orderId: id, amountMinor, createdAt: new Date(), createdByUserId: session.source === "staff" ? session.userId : "env-admin", createdByEmail: session.email, createdByRole: session.role, workspaceId: "electric-house", requestHash };
    const paymentClientSession = client.startSession(); let savedOrder: Record<string, unknown> | null = null;
    try {
      await paymentClientSession.withTransaction(async () => {
        const inserted = await payments.insertOne(payment, { session: paymentClientSession });
        if (!inserted.acknowledged) throw new Error("Payment could not be recorded");
        const remainingMinor = Number(current.amountMinor) - Number(current.totalPaidMinor ?? 0) - amountMinor;
        const update: Document = { $inc: { totalPaidMinor: amountMinor, revision: 1 }, $push: { payments: payment }, $set: { updatedAt: payment.createdAt, outstandingMinor: remainingMinor, status: remainingMinor === 0 ? "Paid" : "Pending" } };
        const updated = await orders.findOneAndUpdate({ _id: id, revision: current.revision ?? 1, totalPaidMinor: current.totalPaidMinor ?? 0, status: { $ne: "Completed" } }, update, { returnDocument: "after", session: paymentClientSession });
        if (!updated) throw new Error("Order changed while recording this payment; reload and try again");
        savedOrder = updated;
      }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
    } catch (error) { if (typeof error === "object" && error !== null && "code" in error && error.code === 11000) { const replay = await payments.findOne({ _id: body.paymentId }); if (replay?.requestHash === requestHash) { const latest = await orders.findOne({ _id: id }); if (latest) { const { _id: _replayOrderId, requestHash: _replayOrderHash, ...publicOrder } = latest; const { _id: _replayPaymentId, requestHash: _replayPaymentHash, ...publicPayment } = replay; return NextResponse.json({ order: publicOrder, payment: publicPayment }); } } } throw error; }
    finally { await paymentClientSession.endSession(); }
    if (!savedOrder) throw new Error("Payment was not confirmed");
    const { _id: _orderId, requestHash: _orderHash, ...publicOrder } = savedOrder as Record<string, unknown>;
    const { _id: _paymentId, requestHash: _paymentHash, ...publicPayment } = payment;
    return NextResponse.json({ order: publicOrder, payment: publicPayment }, { status: 201 });
  } catch (error) { console.error("Procurement payment failed:", error); const message = error instanceof Error ? error.message : "Payment could not be recorded"; return NextResponse.json({ message }, { status: /changed while|retry/i.test(message) ? 409 : 500 }); }
}
