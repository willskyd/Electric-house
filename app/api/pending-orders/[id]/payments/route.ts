import { createHash } from 'node:crypto'
import type { Document } from 'mongodb'
import { NextResponse } from 'next/server'
import clientPromise from '@/lib/mongodb'
import { hasRole, resolveRequestSession } from '@/lib/auth-session'
import { ensureCollections, INVENTORY_DB, InventoryError, isTransactionUnavailable } from '@/lib/inventory'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ORDERS = 'pendingOrders'
const PAYMENTS = 'pendingOrderPayments'
type PaymentDoc = Document & { _id: string; id: string; orderId: string; amountMinor: number; requestHash: string }
type OrderDoc = Document & { _id: string; id: string; status: string; amountMinor?: number; totalMinor?: number; subtotalMinor?: number; items?: Array<{ quantity: number; unitPriceMinor: number; lineTotalMinor: number }>; payments?: PaymentDoc[]; revision?: number }

function resolveOrderAmountMinor(order: OrderDoc): number | null {
  if (Number.isSafeInteger(order.amountMinor) && Number(order.amountMinor) > 0) return Number(order.amountMinor)
  if (!Array.isArray(order.items) || order.items.length === 0) return null

  let total = 0
  for (const line of order.items) {
    if (
      !Number.isFinite(line.quantity) || line.quantity <= 0 ||
      !Number.isSafeInteger(line.unitPriceMinor) || line.unitPriceMinor < 0 ||
      !Number.isSafeInteger(line.lineTotalMinor) || line.lineTotalMinor < 0 ||
      Math.round(line.unitPriceMinor * line.quantity) !== line.lineTotalMinor
    ) return null
    total += line.lineTotalMinor
    if (!Number.isSafeInteger(total)) return null
  }

  if (total <= 0) return null
  if (Number.isSafeInteger(order.totalMinor) && order.totalMinor !== total) return null
  if (Number.isSafeInteger(order.subtotalMinor) && order.subtotalMinor !== total) return null
  return total
}

export async function POST(request: Request, context: RouteContext<'/api/pending-orders/[id]/payments'>) {
  try {
    const auth = await resolveRequestSession(request)
    if (!auth) return NextResponse.json({ message: 'Authentication required' }, { status: 401 })
    if (!hasRole(auth, ['admin', 'manager', 'salesperson'])) return NextResponse.json({ message: 'You do not have permission to record procurement payments' }, { status: 403 })
    const { id: orderId } = await context.params
    if (!UUID.test(orderId)) return NextResponse.json({ message: 'Procurement request ID is invalid' }, { status: 400 })
    const body = await request.json() as Record<string, unknown>
    if (typeof body.paymentId !== 'string' || !UUID.test(body.paymentId)) return NextResponse.json({ message: 'Payment ID is invalid' }, { status: 400 })
    if (!Number.isSafeInteger(body.amountMinor) || Number(body.amountMinor) <= 0) return NextResponse.json({ message: 'Payment must be greater than zero' }, { status: 400 })
    const paymentId = body.paymentId
    const amountMinor = Number(body.amountMinor)
    const requestHash = createHash('sha256').update(JSON.stringify({ orderId, amountMinor })).digest('hex')
    const client = await clientPromise()
    const db = client.db(INVENTORY_DB)
    await ensureCollections(db, [ORDERS, PAYMENTS])
    const orders = db.collection<OrderDoc>(ORDERS)
    const payments = db.collection<PaymentDoc>(PAYMENTS)
    const duplicate = await payments.findOne({ _id: paymentId })
    if (duplicate) {
      if (duplicate.requestHash !== requestHash) return NextResponse.json({ message: 'This payment ID was already used for another payment' }, { status: 409 })
      const order = await orders.findOne({ _id: orderId })
      if (!order) return NextResponse.json({ message: 'Procurement request was not found' }, { status: 404 })
      const { _id: _orderId, requestHash: _orderHash, ...publicOrder } = order
      const { _id: _paymentId, requestHash: _paymentHash, ...publicPayment } = duplicate
      return NextResponse.json({ order: publicOrder, payment: publicPayment })
    }

    const session = client.startSession()
    let result: { order: OrderDoc; payment: PaymentDoc } | null = null
    try {
      await session.withTransaction(async () => {
        const order = await orders.findOne({ _id: orderId }, { session })
        if (!order) throw new InventoryError('Procurement request was not found', 404)
        if (order.status !== 'Pending') throw new InventoryError('Payments can only be added to pending procurement requests', 409)
        const orderAmountMinor = resolveOrderAmountMinor(order)
        if (orderAmountMinor === null) throw new InventoryError('This legacy request has no reliable saved amount and cannot accept payments until reconciled', 409)
        const confirmedTotal = (order.payments ?? []).reduce((sum, payment) => sum + (Number.isSafeInteger(payment.amountMinor) && payment.amountMinor > 0 ? payment.amountMinor : 0), 0)
        const balance = orderAmountMinor - confirmedTotal
        if (balance <= 0) throw new InventoryError('This procurement request is already fully paid', 409)
        if (amountMinor > balance) throw new InventoryError('Payment exceeds the outstanding balance', 400)
        const at = new Date()
        const payment: PaymentDoc = { _id: paymentId, id: paymentId, orderId, amountMinor, createdAt: at, createdByUserId: auth.source === 'staff' ? auth.userId : 'env-admin', createdByEmail: auth.email, createdByRole: auth.role, workspaceId: 'electric-house', requestHash }
        await payments.insertOne(payment, { session })
        const nextPaid = confirmedTotal + amountMinor
        const updated = await orders.findOneAndUpdate(
          { _id: orderId, status: 'Pending', revision: order.revision ?? 1 },
          { $push: { payments: payment } as Document, $set: { totalPaidMinor: nextPaid, amountMinor: orderAmountMinor, outstandingMinor: orderAmountMinor - nextPaid, paymentStatus: nextPaid === orderAmountMinor ? 'Paid' : 'Partially paid', updatedAt: at }, $inc: { revision: 1 } },
          { returnDocument: 'after', session },
        )
        if (!updated) throw new InventoryError('Procurement request changed while saving the payment. Reload and try again', 409)
      }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } })
    } finally { await session.endSession() }
    const [savedOrder, savedPayment] = await Promise.all([orders.findOne({ _id: orderId }), payments.findOne({ _id: paymentId })])
    if (!savedOrder || !savedPayment) throw new Error('Payment transaction completed without a result')
    const { _id: _orderId, requestHash: _orderHash, ...publicOrder } = savedOrder
    const { _id: _paymentId, requestHash: _paymentHash, ...publicPayment } = savedPayment
    return NextResponse.json({ order: publicOrder, payment: publicPayment }, { status: 201 })
  } catch (error) {
    if (error instanceof InventoryError) return NextResponse.json({ message: error.message }, { status: error.status })
    if (isTransactionUnavailable(error)) return NextResponse.json({ message: 'Procurement payments need database transaction support; no payment was recorded' }, { status: 503 })
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) return NextResponse.json({ message: 'This payment ID was already submitted. Reload the request to see its confirmed status.' }, { status: 409 })
    console.error('Procurement payment failed:', error)
    return NextResponse.json({ message: 'Procurement payment could not be recorded' }, { status: 500 })
  }
}
