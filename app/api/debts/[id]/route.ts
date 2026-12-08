import { DB_NAME as ELECTRIC_HOUSE_DB } from "@/lib/database";
import { createHash } from "node:crypto";
import clientPromise from "@/lib/mongodb";
import { NextResponse } from "next/server";
import { hasRole, resolveRequestSession } from "@/lib/auth-session";

const DB_NAME = ELECTRIC_HOUSE_DB;
const COLLECTION = "debts";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function debtSelector(value: string): { id: number | string } | null {
  const numericId = Number(value);
  if (Number.isSafeInteger(numericId) && numericId > 0) return { id: numericId };
  return value.trim() ? { id: value } : null;
}

function publicDebt(value: Record<string, any>) {
  const { _id, appliedOperations, ...debt } = value;
  return debt;
}

function debtSettlementSaleId(debtId: unknown) {
  const hash = createHash("sha256").update(String(debtId)).digest("hex").slice(0, 32);
  return `debt-settlement-${hash}`;
}

async function ensureDebtSettlementSale(db: any, debt: any, saleId: string, authSession: any) {
  const createdAt = new Date(String(debt.paidAt));
  const totalMinor = Math.round(Number(debt.amount) * 100);

  if (!Number.isFinite(createdAt.getTime()) || !Number.isSafeInteger(totalMinor) || totalMinor <= 0) {
    throw new Error("Completed debt has an invalid settlement date or amount");
  }

  const settings = await db.collection("settings").findOne({ key: "workspace" });
  const workspace = typeof settings?.workspace === "string" && settings.workspace.trim()
    ? settings.workspace.trim()
    : "Electric House";
  const currency = ["NGN", "USD", "EUR", "GBP"].includes(String(settings?.currency))
    ? String(settings.currency)
    : "NGN";

  const sourceItems = Array.isArray(debt.items) ? debt.items : [];
  const items = sourceItems.map((item: any) => {
    const quantityValue = Number(item.quantity ?? 1);
    const quantity = Math.round(quantityValue * 1000) / 1000;
    const lineTotalMinor = Number.isFinite(Number(item.price))
      ? Math.round(Number(item.price) * 100)
      : Math.round(Number(item.unitPrice ?? 0) * quantity * 100);
    const unitPriceMinor = Number.isSafeInteger(item.unitPriceMinor) && item.unitPriceMinor >= 0
      ? item.unitPriceMinor
      : Math.round(Number(item.unitPrice ?? (lineTotalMinor / 100 / quantity)) * 100);

    return {
      productId: Number.isSafeInteger(item.productId) && item.productId > 0 ? item.productId : 0,
      name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : "Debt item",
      sku: String(item.sku ?? item.model ?? ""),
      barcode: String(item.barcode ?? ""),
      quantity: Number.isFinite(quantity) && quantity > 0 ? quantity : 1,
      unitPriceMinor: Number.isSafeInteger(unitPriceMinor) && unitPriceMinor >= 0 ? unitPriceMinor : 0,
      lineTotalMinor: Number.isSafeInteger(lineTotalMinor) && lineTotalMinor >= 0 ? lineTotalMinor : 0,
    };
  });

  if (!items.length) {
    items.push({
      productId: 0,
      name: `Debt settlement ${String(debt.invoice ?? "")}`.trim(),
      sku: "",
      barcode: "",
      quantity: 1,
      unitPriceMinor: totalMinor,
      lineTotalMinor: totalMinor,
    });
  }

  const sale = {
    _id: saleId,
    id: saleId,
    receiptNumber: `DS-${createdAt.toISOString().slice(0, 10).replace(/-/g, "")}-${saleId.slice(-8).toUpperCase()}`,
    businessName: workspace,
    currency,
    createdAt,
    sourceType: "debt-settlement",
    debtId: String(debt.id),
    createdByUserId: authSession.source === "staff" ? authSession.userId : undefined,
    createdByEmail: authSession.email,
    createdByRole: authSession.role,
    items,
    subtotalMinor: totalMinor,
    discountMinor: 0,
    taxMinor: 0,
    totalMinor,
    customerName: String(debt.customer ?? ""),
    payment: {
      method: "debt-settlement",
      status: "paid",
      amountTenderedMinor: totalMinor,
      changeMinor: 0,
    },
  };

  const sales = db.collection("sales");
  await sales.updateOne({ _id: saleId }, { $setOnInsert: sale }, { upsert: true });
  const saved = await sales.findOne({ _id: saleId });

  if (!saved || saved.sourceType !== "debt-settlement" || String(saved.debtId) !== String(debt.id)) {
    throw new Error("Could not confirm the debt-settlement receipt");
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const authSession = await resolveRequestSession(request);
    if (!authSession) return NextResponse.json({ message: "Authentication required" }, { status: 401 });
    if (!hasRole(authSession, ["admin", "manager", "salesperson"])) {
      return NextResponse.json({ message: "You do not have permission to update debts" }, { status: 403 });
    }

    const { id } = await params;
    const selector = debtSelector(id);
    if (!selector) return NextResponse.json({ message: "Invalid debt ID" }, { status: 400 });
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ message: "Debt update must be an object" }, { status: 400 });
    const input = body as Record<string, any>;
    if (typeof input.operationId !== "string" || !UUID_PATTERN.test(input.operationId)) return NextResponse.json({ message: "A valid operation ID is required" }, { status: 400 });
    const expectedRevision = input.expectedRevision;
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) return NextResponse.json({ message: "A valid debt revision is required" }, { status: 400 });

    const client = await clientPromise();
    const db = client.db(DB_NAME);
    const collection = db.collection<any>(COLLECTION);
    const existing = await collection.findOne(selector);
    if (!existing) return NextResponse.json({ message: "Debt not found" }, { status: 404 });
    const updates: Record<string, unknown> = {};
    for (const field of ["customer", "invoice", "receiptNumber", "items", "amount", "payments", "due", "createdAt", "paidAt"]) {
      if (input[field] !== undefined) updates[field] = input[field];
    }
    if (authSession.role === "salesperson") {
      const paymentFields = ["payments", "paidAt"];

      for (const field of Object.keys(updates)) {
        if (!paymentFields.includes(field)) {
          delete updates[field];
        }
      }

      if (!("payments" in updates)) {
        return NextResponse.json({ message: "A payment update is required" }, { status: 400 });
      }
    }

    const requestHash = createHash("sha256").update(JSON.stringify(updates)).digest("hex");
    const priorOperation = (existing.appliedOperations ?? []).find((operation: any) => operation.id === input.operationId);
    if (priorOperation) {
      if (priorOperation.hash !== requestHash) return NextResponse.json({ message: "Operation ID was already used for different debt details" }, { status: 409 });
      if (typeof existing.settlementSaleId === "string" && existing.paidAt) {
        await ensureDebtSettlementSale(db, existing, existing.settlementSaleId, authSession);
      }
      return NextResponse.json(publicDebt(existing));
    }

    const currentRevision = Number.isSafeInteger(existing.revision) ? existing.revision : 0;
    if (currentRevision !== expectedRevision) return NextResponse.json({ message: "Debt changed on the server. Review the current record before retrying." }, { status: 409 });
    if (updates.amount !== undefined && (!Number.isFinite(Number(updates.amount)) || Number(updates.amount) <= 0)) return NextResponse.json({ message: "Debt amount must be greater than zero" }, { status: 400 });
    if (updates.payments !== undefined) {
      if (!Array.isArray(updates.payments) || updates.payments.some((payment: any) => !payment || (typeof payment.id !== "string" && typeof payment.id !== "number") || !Number.isFinite(Number(payment.amount)) || Number(payment.amount) <= 0 || typeof payment.date !== "string")) {
        return NextResponse.json({ message: "Payments must have a valid ID, positive amount, and date" }, { status: 400 });
      }
      const incoming = updates.payments as Array<{ id: string | number; amount: number; date: string }>;
      const prior = Array.isArray(existing.payments) ? existing.payments : [];
      if (prior.some((payment: any) => !incoming.some((next) => next.id === payment.id && Number(next.amount) === Number(payment.amount) && next.date === payment.date))) {
        return NextResponse.json({ message: "Existing payments cannot be changed or removed" }, { status: 409 });
      }
      if (new Set(incoming.map((payment) => String(payment.id))).size !== incoming.length) return NextResponse.json({ message: "Payment IDs must be unique" }, { status: 400 });
      const paid = incoming.reduce((sum, payment) => sum + Math.round(Number(payment.amount) * 100), 0);
      const amount = Math.round(Number(updates.amount ?? existing.amount) * 100);
      if (paid > amount) return NextResponse.json({ message: "Payments cannot exceed the debt balance" }, { status: 400 });
      if (updates.paidAt && paid !== amount) return NextResponse.json({ message: "A debt can only be marked paid when its full balance is covered" }, { status: 400 });
    }
    let settlementSaleId: string | null = null;
    if (updates.payments !== undefined) {
      const previousPaidMinor = (existing.payments ?? []).reduce((sum: number, payment: any) => sum + Math.round(Number(payment.amount) * 100), 0);
      const nextPayments = updates.payments as Array<{ amount: number; date: string }>;
      const nextPaidMinor = nextPayments.reduce((sum, payment) => sum + Math.round(Number(payment.amount) * 100), 0);
      const previousAmountMinor = Math.round(Number(existing.amount) * 100);
      const nextAmountMinor = Math.round(Number(updates.amount ?? existing.amount) * 100);
      const wasFullyPaid = previousAmountMinor > 0 && previousPaidMinor >= previousAmountMinor;
      const isFullyPaid = nextAmountMinor > 0 && nextPaidMinor >= nextAmountMinor;

      if (!wasFullyPaid && isFullyPaid) {
        const completionDate = updates.paidAt ?? nextPayments.at(-1)?.date;
        if (typeof completionDate !== "string" || !Number.isFinite(Date.parse(completionDate))) {
          return NextResponse.json({ message: "A valid final payment date is required" }, { status: 400 });
        }
        updates.paidAt = completionDate;
        settlementSaleId = typeof existing.settlementSaleId === "string"
          ? existing.settlementSaleId
          : debtSettlementSaleId(existing.id ?? id);
      }
    }

    const result = await collection.updateOne(
      { ...selector, revision: existing.revision ?? { $exists: false }, appliedOperations: { $not: { $elemMatch: { id: input.operationId } } } },
      { $set: { ...updates, ...(settlementSaleId ? { settlementSaleId } : {}), revision: currentRevision + 1 }, $push: { appliedOperations: { id: input.operationId, hash: requestHash } } } as any,
    );
    if (result.matchedCount === 0) return NextResponse.json({ message: "Debt changed on the server. Review the current record before retrying." }, { status: 409 });
    const updated = await collection.findOne(selector);
    if (settlementSaleId && updated) {
      await ensureDebtSettlementSale(db, updated, settlementSaleId, authSession);
    }
    return NextResponse.json(publicDebt(updated));
  } catch (error) {
    console.error("Failed to update debt:", error);
    return NextResponse.json({ message: "Failed to update debt" }, { status: 500 });
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const authSession = await resolveRequestSession(request);
    if (!authSession) return NextResponse.json({ message: "Authentication required" }, { status: 401 });
    if (!hasRole(authSession, ["admin"])) {
      return NextResponse.json({ message: "Only an admin can delete debts" }, { status: 403 });
    }

    const { id } = await params;
    const selector = debtSelector(id);
    if (!selector) return NextResponse.json({ message: "Invalid debt ID" }, { status: 400 });
    const client = await clientPromise();
    const result = await client.db(DB_NAME).collection(COLLECTION).deleteOne(selector);
    if (result.deletedCount === 0) return NextResponse.json({ message: "Debt not found" }, { status: 404 });
    return NextResponse.json({ success: true, message: "Debt deleted successfully" });
  } catch (error) {
    console.error("Failed to delete debt:", error);
    return NextResponse.json({ message: "Failed to delete debt" }, { status: 500 });
  }
}
