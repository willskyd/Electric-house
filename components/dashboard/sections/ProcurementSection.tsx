'use client'

import { useCallback, useEffect, useState } from 'react'
import { Check, ShoppingBasket } from 'lucide-react'
import type { Product } from '../types'
import { money } from '../utils'
import { cacheServerCollection, listQueuedOperations, readLocalCollection, saveLocalRecordAndOperation, shouldAttemptServerRequest, shouldQueueAfterServerFailure, writeLocalRecord } from '@/lib/offline-queue'

type ProcurementPayment = { id: string; amountMinor: number; createdAt: string; createdByUserId?: string; createdByEmail?: string; createdByRole?: string }
type ProcurementOrder = { id: string; productId: number; itemName: string; sku: string; quantity: number; amountMinor: number; totalPaidMinor: number; outstandingMinor: number; status: 'Pending' | 'Paid' | 'Completed'; payments: ProcurementPayment[]; createdAt: string; createdByUserId?: string; createdByEmail?: string; createdByRole?: string; syncStatus?: string }
const orderBalance = (order: ProcurementOrder) => Math.max(0, order.amountMinor - order.totalPaidMinor)

export function ProcurementSection({ products, currency, user, onInventoryChanged }: { products: Product[]; currency: string; user: { email: string; userId?: string; role: 'admin' | 'manager' | 'salesperson' } | null; onInventoryChanged: () => Promise<void> }) {
  const canManage = user?.role === 'admin' || user?.role === 'manager'
  const ownerKey = user ? user.role === 'admin' ? `admin:${user.email.trim().toLowerCase()}` : user.userId ? `staff:${user.userId}` : null : null
  const [orders, setOrders] = useState<ProcurementOrder[]>([]), [productId, setProductId] = useState(''), [quantity, setQuantity] = useState(''), [amount, setAmount] = useState(''), [from, setFrom] = useState(''), [to, setTo] = useState(''), [loading, setLoading] = useState(true), [saving, setSaving] = useState(false), [paymentDrafts, setPaymentDrafts] = useState<Record<string, string>>({}), [busyOrder, setBusyOrder] = useState<string | null>(null), [error, setError] = useState(''), [message, setMessage] = useState('')
  const load = useCallback(async () => {
    setLoading(true)
    try { const response = await fetch('/api/procurement', { cache: 'no-store' }); if (!response.ok) throw new Error('Orders are not available from the server.'); const rows = (await response.json() as ProcurementOrder[]).map((row) => ({ ...row, syncStatus: 'Synced' })); await cacheServerCollection('procurementOrders', rows as Array<ProcurementOrder & Record<string, unknown>>); const local = await readLocalCollection<ProcurementOrder>('procurementOrders').catch(() => []); const pending = local.filter((row) => row.syncStatus !== 'Synced'); setOrders([...new Map([...pending, ...rows].map((row) => [row.id, row])).values()].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))) }
    catch { setOrders(await readLocalCollection<ProcurementOrder>('procurementOrders').catch(() => [])) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { void load() }, [load])
  useEffect(() => { const changed = () => void load(); window.addEventListener('electric-house-queue-changed', changed); return () => window.removeEventListener('electric-house-queue-changed', changed) }, [load])
  const filtered = orders.filter((order) => (!from || order.createdAt.slice(0, 10) >= from) && (!to || order.createdAt.slice(0, 10) <= to))
  const saveOrder = async (event: React.FormEvent) => {
    event.preventDefault(); setError(''); setMessage('')
    const qty = Number(quantity), numeric = Number(amount), product = products.find((row) => String(row.id) === productId)
    if (!canManage) { setError('You do not have permission to create procurement orders.'); return }
    if (!product || !Number.isFinite(qty) || qty <= 0 || Math.abs(qty * 1000 - Math.round(qty * 1000)) > 1e-6 || !Number.isFinite(numeric) || numeric <= 0 || Math.abs(numeric * 100 - Math.round(numeric * 100)) > 1e-6) { setError('Choose an item, enter a quantity above zero, and enter an amount above zero.'); return }
    setSaving(true)
    try {
      const id = crypto.randomUUID(), payload = { operationId: id, productId: product.id, quantity: qty, amountMinor: Math.round(numeric * 100) }
      const local: ProcurementOrder = { id, productId: product.id, itemName: product.name, sku: product.sku || product.model, quantity: qty, amountMinor: payload.amountMinor, totalPaidMinor: 0, outstandingMinor: payload.amountMinor, payments: [], status: 'Pending', createdAt: new Date().toISOString(), createdByEmail: user?.email, createdByUserId: user?.userId ?? 'env-admin', createdByRole: user?.role, syncStatus: 'Pending Sync' }
      let saved = local
      const queue = async () => { await saveLocalRecordAndOperation('procurementOrders', id, local, { id, type: 'procurement.create', label: `Procurement ${product.name}`, target: '/api/procurement', method: 'POST', payload, recordCollection: 'procurementOrders', recordId: id, ...(ownerKey ? { ownerKey } : {}) }); window.dispatchEvent(new Event('electric-house-queue-changed')) }
      if (shouldAttemptServerRequest()) { let response: Response | null = null; try { response = await fetch('/api/procurement', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }) } catch (cause) { if (!(cause instanceof TypeError)) throw cause }; if (!response) await queue(); else if (response.ok) { saved = await response.json() as ProcurementOrder; await writeLocalRecord('procurementOrders', id, saved, false) } else if (await shouldQueueAfterServerFailure(response)) await queue(); else { const result = await response.json().catch(() => null); throw new Error(result?.message ?? 'Order could not be saved.') } } else await queue()
      setOrders((rows) => [saved, ...rows.filter((row) => row.id !== id)]); setProductId(''); setQuantity(''); setAmount(''); setMessage(saved.syncStatus ? 'Order saved locally and waiting to sync.' : 'Procurement order created and marked pending.')
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Order could not be saved.') } finally { setSaving(false) }
  }
  const addPayment = async (order: ProcurementOrder) => {
    setError(''); setMessage(''); const numeric = Number(paymentDrafts[order.id]); const amountMinor = Math.round(numeric * 100)
    if (!canManage || !Number.isSafeInteger(amountMinor) || amountMinor <= 0 || amountMinor > orderBalance(order)) { setError('Payment must be greater than zero and cannot exceed the outstanding balance.'); return }
    setBusyOrder(order.id)
    try {
      const paymentId = crypto.randomUUID(), at = new Date().toISOString(), payment: ProcurementPayment = { id: paymentId, amountMinor, createdAt: at, createdByUserId: user?.userId ?? 'env-admin', createdByEmail: user?.email, createdByRole: user?.role }, next: ProcurementOrder = { ...order, payments: [...order.payments, payment], totalPaidMinor: order.totalPaidMinor + amountMinor, outstandingMinor: orderBalance(order) - amountMinor, status: orderBalance(order) === amountMinor ? 'Paid' : 'Pending', syncStatus: 'Pending Sync' }
      const payload = { paymentId, amountMinor }, target = `/api/procurement/${encodeURIComponent(order.id)}/payments`
      const queue = async () => { const queued = await listQueuedOperations(), create = queued.find((op) => op.type === 'procurement.create' && op.recordId === order.id && op.status !== 'synchronized'); await saveLocalRecordAndOperation('procurementOrders', order.id, next, { id: paymentId, type: 'procurement.payment', label: `Payment for ${order.itemName}`, target, method: 'POST', payload, recordCollection: 'procurementOrders', recordId: order.id, ...(ownerKey ? { ownerKey } : {}), ...(create ? { dependsOn: create.id } : {}) }); window.dispatchEvent(new Event('electric-house-queue-changed')) }
      let saved = next
      if (order.syncStatus === 'Pending Sync' || order.syncStatus === 'Sync Failed' || !shouldAttemptServerRequest()) await queue()
      else { let response: Response | null = null; try { response = await fetch(target, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }) } catch (cause) { if (!(cause instanceof TypeError)) throw cause }; const result = response ? await response.json().catch(() => null) : null; if (!response) await queue(); else if (response.ok) { saved = result.order as ProcurementOrder; await writeLocalRecord('procurementOrders', order.id, saved, false) } else if (await shouldQueueAfterServerFailure(response)) await queue(); else throw new Error(result?.message ?? 'Payment could not be recorded.') }
      setOrders((rows) => rows.map((row) => row.id === order.id ? saved : row)); setPaymentDrafts((drafts) => ({ ...drafts, [order.id]: '' })); setMessage(saved.syncStatus ? 'Payment saved on this device and waiting to sync.' : 'Payment recorded.')
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Payment could not be recorded.') } finally { setBusyOrder(null) }
  }
  const complete = async (order: ProcurementOrder) => {
    if (orderBalance(order) !== 0) { setError('The full payment must be recorded before the order can be completed.'); return }
    setError(''); setBusyOrder(order.id)
    const queueCompletion = async () => {
      const queued = await listQueuedOperations(), dependencies = queued.filter((operation) => operation.type === 'procurement.payment' && operation.recordId === order.id && operation.status !== 'synchronized').map((operation) => operation.id)
      const operationId = crypto.randomUUID(), local = { ...order, status: 'Completed' as const, syncStatus: 'Pending Sync' }
      await saveLocalRecordAndOperation('procurementOrders', order.id, local, { id: operationId, type: 'procurement.complete', label: `Complete procurement ${order.itemName}`, target: `/api/procurement/${encodeURIComponent(order.id)}`, method: 'PATCH', payload: { status: 'Completed', productId: order.productId }, recordCollection: 'procurementOrders', recordId: order.id, ...(ownerKey ? { ownerKey } : {}), ...(dependencies.length ? { dependsOn: dependencies } : {}) })
      setOrders((rows) => rows.map((row) => row.id === order.id ? local : row)); window.dispatchEvent(new Event('electric-house-queue-changed')); setMessage('Completion saved locally. Stock will update after the payment and completion synchronize.')
    }
    try {
      if (!shouldAttemptServerRequest() || order.syncStatus === 'Pending Sync' || order.syncStatus === 'Sync Failed') { await queueCompletion(); return }
      let response: Response | null = null
      try { response = await fetch(`/api/procurement/${encodeURIComponent(order.id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'Completed' }) }) } catch (cause) { if (!(cause instanceof TypeError)) throw cause }
      if (!response) { await queueCompletion(); return }
      const result = await response.json().catch(() => null); if (!response.ok) throw new Error(result?.message ?? 'Order could not be completed.'); setOrders((rows) => rows.map((row) => row.id === order.id ? result as ProcurementOrder : row)); await onInventoryChanged(); setMessage('Order completed. Stock was updated once.')
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Order could not be completed.') } finally { setBusyOrder(null) }
  }
  return <div className="space-y-5">
    {canManage && <section className="panel"><div className="panel-heading"><div><h2>New procurement order</h2><p>Orders remain pending until the full cost is paid and completion is confirmed.</p></div></div><form onSubmit={(event) => void saveOrder(event)} className="grid gap-4 p-4 sm:grid-cols-3"><label className="form-field">Item<select value={productId} onChange={(e) => setProductId(e.target.value)} required><option value="">Choose stock item</option>{products.filter((item) => item.status.toLowerCase() !== 'discontinued').map((item) => <option key={item.id} value={item.id}>{item.name} · {item.sku || item.model}</option>)}</select></label><label className="form-field">Quantity<input type="number" min="0.001" step="0.001" value={quantity} onChange={(e) => setQuantity(e.target.value)} required /></label><label className="form-field">Total amount<input type="number" min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required /></label><div className="sm:col-span-3"><button className="primary-button" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Create procurement order'}</button></div></form></section>}
    <section className="panel"><div className="panel-heading"><div><h2>Pending procurement orders</h2><p>Payment history and current balance for each stock purchase.</p></div><ShoppingBasket /></div><div className="flex flex-wrap gap-3 px-4 pb-4"><label className="form-field">From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label><label className="form-field">To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label></div>{error && <p className="field-error px-4" role="alert">{error}</p>}{message && <p className="px-4 text-sm text-green-700" role="status">{message}</p>}
      {loading ? <p className="p-5 text-sm text-slate-500">Loading procurement orders…</p> : filtered.length ? <div className="space-y-3 p-4">{filtered.map((order) => <article key={order.id} className="rounded-xl border border-slate-200 p-4 dark:border-slate-700"><div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-semibold">{order.itemName}</h3><p className="text-sm text-slate-500">{order.quantity} units · {order.sku} · {new Date(order.createdAt).toLocaleString()}</p></div><span className="status-pill">{order.syncStatus === 'Pending Sync' ? 'Pending sync' : order.status}</span></div><div className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-3"><span>Total <b>{money(order.amountMinor / 100, currency)}</b></span><span>Paid <b>{money(order.totalPaidMinor / 100, currency)}</b></span><span>Outstanding <b>{money(orderBalance(order) / 100, currency)}</b></span></div><div className="mt-3 text-sm"><b>Payment history</b>{order.payments.length ? order.payments.map((payment) => <p key={payment.id} className="text-slate-600">{money(payment.amountMinor / 100, currency)} · {new Date(payment.createdAt).toLocaleString()} · {payment.createdByEmail ?? 'This device'}</p>) : <p className="text-slate-500">No payments recorded.</p>}</div>{canManage && order.status !== 'Completed' && <div className="mt-4 flex flex-wrap items-end gap-2"><label className="form-field">Add payment<input type="number" min="0.01" max={orderBalance(order) / 100} step="0.01" value={paymentDrafts[order.id] ?? ''} onChange={(e) => setPaymentDrafts((draft) => ({ ...draft, [order.id]: e.target.value }))} disabled={orderBalance(order) === 0} placeholder={orderBalance(order) ? 'Amount' : 'Fully paid'} /></label><button className="secondary-button" type="button" disabled={busyOrder === order.id || orderBalance(order) === 0} onClick={() => void addPayment(order)}>{busyOrder === order.id ? 'Saving…' : 'Add Payment'}</button>{orderBalance(order) === 0 && <button className="primary-button" type="button" disabled={busyOrder === order.id || !!order.syncStatus} onClick={() => void complete(order)}>{busyOrder === order.id ? 'Completing…' : 'Complete and receive stock'}</button>}</div>}</article>)}</div> : <div className="empty"><ShoppingBasket /><b>No procurement orders</b><span>New orders will appear here with their payment progress.</span></div>}
    </section>
  </div>
}
