import { NextResponse } from "next/server";
import { DB_NAME } from "@/lib/database";
import clientPromise from "@/lib/mongodb";
import { hasRole, resolveRequestSession } from "@/lib/auth-session";

export async function GET(request: Request) {
  try {
    const session = await resolveRequestSession(request);
    if (!session) return NextResponse.json({ message: "Authentication required" }, { status: 401 });
    if (!hasRole(session, ["admin", "manager"])) return NextResponse.json({ message: "Access denied" }, { status: 403 });
    const params = new URL(request.url).searchParams;
    const from = new Date(params.get("from") ?? ""), to = new Date(params.get("to") ?? "");
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) return NextResponse.json({ message: "A valid date range is required" }, { status: 400 });
    const db = (await clientPromise()).db(DB_NAME);
    const [sales, expenses, debts, procurementPayments] = await Promise.all([
      db.collection("sales").find({ createdAt: { $gte: from, $lt: to }, cancelled: { $ne: true }, status: { $not: /^(cancelled|void|refunded)$/i }, "payment.status": { $not: /^(cancelled|void|refunded)$/i } }).toArray(),
      db.collection("expenses").find({ workspaceId: "electric-house", expenseAt: { $gte: from, $lt: to }, voided: { $ne: true } }).toArray(),
      db.collection("debts").find({ "payments.0": { $exists: true } }, { projection: { id: 1, payments: 1 } }).toArray(),
      db.collection("pendingOrderPayments").find({ workspaceId: "electric-house", createdAt: { $gte: from, $lt: to } }).toArray(),
    ]);
    let cashReceivedMinor = 0, transferReceivedMinor = 0, discountMinor = 0, changeMinor = 0, totalSalesMinor = 0;
    let partPaymentsReceivedMinor = 0;
    const confirmedDebtPaymentIds: string[] = [];
    const confirmedProcurementPaymentIds: string[] = [];

    for (const debt of debts) {
      for (const payment of Array.isArray(debt.payments) ? debt.payments : []) {
        const paidAt = new Date(String(payment.date ?? ""));
        const amountMinor = Math.round(Number(payment.amount) * 100);
        if (!Number.isFinite(paidAt.getTime()) || paidAt < from || paidAt >= to ||
            !Number.isSafeInteger(amountMinor) || amountMinor <= 0) continue;
        partPaymentsReceivedMinor += amountMinor;
        if (payment.id !== undefined) confirmedDebtPaymentIds.push(String(payment.id));
      }
    }

    for (const payment of procurementPayments) {
      const amountMinor = Number(payment.amountMinor);
      if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) continue;
      partPaymentsReceivedMinor += amountMinor;
      if (payment.id !== undefined) confirmedProcurementPaymentIds.push(String(payment.id));
    }

    for (const sale of sales) {
      const payment = sale.payment ?? {};
      const total = Number.isSafeInteger(sale.totalMinor) ? sale.totalMinor : 0;
      if (sale.sourceType === "debt-settlement" || payment.method === "debt-settlement" || sale.pendingOrderId) continue;
      const transfer = Number.isSafeInteger(payment.transferReceivedMinor) ? payment.transferReceivedMinor : payment.method === "transfer" ? Number(payment.amountTenderedMinor ?? total) : 0;
      const cash = Number.isSafeInteger(payment.cashReceivedMinor) ? payment.cashReceivedMinor : payment.method === "transfer" ? 0 : Math.max(0, Number(payment.amountTenderedMinor ?? total) - transfer);
      cashReceivedMinor += cash; transferReceivedMinor += transfer;
      discountMinor += Number.isSafeInteger(sale.discountMinor) ? sale.discountMinor : 0;
      changeMinor += Number.isSafeInteger(payment.changeMinor) ? payment.changeMinor : 0;
      totalSalesMinor += total;
    }
    totalSalesMinor += partPaymentsReceivedMinor;

    let expensesMinor = 0, cashExpensesMinor = 0, transferExpensesMinor = 0;
    for (const expense of expenses) {
      const amount = Number.isSafeInteger(expense.amountMinor) ? expense.amountMinor : 0;
      if (expense.entryType === "opening-cash") {
        cashReceivedMinor += amount;
        continue;
      }
      expensesMinor += amount;
      if (expense.paymentMethod === "cash") cashExpensesMinor += amount;
      else if (expense.paymentMethod === "transfer") transferExpensesMinor += amount;
    }
    return NextResponse.json({ cashReceivedMinor, transferReceivedMinor, discountMinor, changeMinor, totalSalesMinor, partPaymentsReceivedMinor, expensesMinor, cashExpensesMinor, transferExpensesMinor, expectedPhysicalCashMinor: cashReceivedMinor - changeMinor - cashExpensesMinor, confirmedSaleIds: sales.map((sale) => String(sale._id ?? sale.id)), confirmedExpenseIds: expenses.map((expense) => String(expense._id ?? expense.id)), confirmedDebtPaymentIds, confirmedProcurementPaymentIds });
  } catch (error) { console.error("Financial summary failed:", error); return NextResponse.json({ message: "Daily money analysis could not be loaded" }, { status: 500 }); }
}
