'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Clock3, Package, Printer, Search, ShieldAlert, X } from 'lucide-react'
import { listQueuedOperations, readLocalCollection, saveLocalRecordAndOperation, savePendingOrderAndOperation, shouldAttemptServerRequest, shouldQueueAfterServerFailure, writeLocalRecord } from '@/lib/offline-queue'
import type { PendingOrder, PendingOrderPayment, Product, Sale } from '../types'
import { money } from '../utils'

type Filter = 'All' | 'Pending' | 'Accepted' | 'Rejected'

export function PendingOrdersSection({ orders, setOrders, setProducts, currency, workspace, user, onPrint, onActivity }: {
  orders: PendingOrder[]
  setOrders: React.Dispatch<React.SetStateAction<PendingOrder[]>>
  setProducts: React.Dispatch<React.SetStateAction<Product[]>>
  currency: string
  workspace: string
  user: { email: string; userId?: string; role: 'admin' | 'manager' | 'salesperson' } | null
  onPrint: (sale: Sale) => Promise<void>
  onActivity: (text: string, detail: string) => void
}) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('All')
  const [selected, setSelected] = useState<PendingOrder | null>(null)
  const [confirm, setConfirm] = useState<'accept' | 'reject' | null>(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const [paymentAmount, setPaymentAmount] = useState('')
  const [paymentSaving, setPaymentSaving] = useState(false)
  const [paymentNotice, setPaymentNotice] = useState('')
  const [reconciliationAmount, setReconciliationAmount] = useState('')
  const [reconciliationReason, setReconciliationReason] = useState('')
  const [reconciliationSaving, setReconciliationSaving] = useState(false)
  const lock = useRef(false)
  const paymentLock = useRef(false)
  const reconciliationLock = useRef(false)
  const pending = orders.filter((order) => order.status === 'Pending')
  const amountOf = (order: PendingOrder): number | null => {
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

    if (total <= 0 || !Number.isSafeInteger(order.totalMinor) || order.totalMinor !== total) return null
    if (Number.isSafeInteger(order.subtotalMinor) && order.subtotalMinor !== total) return null
    return total
  }
  const paymentTotal = (order: PendingOrder, includeQueued: boolean) => (order.payments ?? []).reduce((sum, payment) => {
    if (!Number.isSafeInteger(payment.amountMinor) || payment.amountMinor <= 0) return sum
    if (!includeQueued && (payment.syncStatus === 'Pending Sync' || payment.syncStatus === 'Sync Failed')) return sum
    return sum + payment.amountMinor
  }, 0)
  const hasUnconfirmedPayment = (order: PendingOrder) => (order.payments ?? []).some((payment) => payment.syncStatus === 'Pending Sync' || payment.syncStatus === 'Sync Failed')
  const reconcileAmount = async () => {
    if (!selected || reconciliationLock.current) return
    const value = Number(reconciliationAmount), amountMinor = Math.round(value * 100)
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || Math.abs(value * 100 - amountMinor) > 0.000001 || !reconciliationReason.trim()) { setError('Enter a positive amount and a reason for the reconciliation.'); return }
    reconciliationLock.current = true; setReconciliationSaving(true); setError('')
    const operationId = crypto.randomUUID(), at = new Date().toISOString()
    const updated: PendingOrder = { ...selected, amountMinor, totalPaidMinor: 0, outstandingMinor: amountMinor, paymentStatus: 'Unpaid', history: [...selected.history, { at, actor: user?.email ?? 'Current user', event: 'Legacy procurement amount reconciled', detail: `${money(amountMinor / 100, currency)} · ${reconciliationReason.trim()}` }], localPending: true }
    const payload = { orderId: selected.id, action: 'reconcile-amount', operationId, amountMinor, reason: reconciliationReason.trim() }
    try {
      let response: Response | null = null
      if (!selected.localPending && shouldAttemptServerRequest()) {
        try { response = await fetch('/api/pending-orders', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }) }
        catch (cause) { if (!(cause instanceof TypeError)) throw cause }
      }
      if (response?.ok) {
        const result = await response.json() as { order: PendingOrder }
        await writeLocalRecord('pendingOrders', selected.id, result.order, false)
        setOrders((current) => current.map((order) => order.id === selected.id ? result.order : order)); setSelected(result.order)
      } else if (response && !(await shouldQueueAfterServerFailure(response))) {
        const result = await response.json().catch(() => null); throw new Error(result?.message ?? 'Amount reconciliation failed.')
      } else {
        const queued: PendingOrder = { ...updated, amountReconciliation: { amountMinor, reason: reconciliationReason.trim(), at, userId: user?.userId, email: user?.email ?? 'Current user', role: user?.role === 'manager' ? 'manager' : 'admin' } }
        await saveLocalRecordAndOperation('pendingOrders', selected.id, queued, { id: operationId, type: 'pending-order.reconcile-amount', label: `Reconcile ${selected.reference}`, target: '/api/pending-orders', method: 'PATCH', payload, recordCollection: 'pendingOrders', recordId: selected.id })
        setOrders((current) => current.map((order) => order.id === selected.id ? queued : order)); setSelected(queued)
        window.dispatchEvent(new Event('electric-house-queue-changed'))
        setPaymentNotice('Reconciliation saved on this device and awaiting synchronization. Payments and acceptance remain unconfirmed until sync completes.')
      }
      setReconciliationAmount(''); setReconciliationReason('')
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Amount reconciliation failed.') }
    finally { reconciliationLock.current = false; setReconciliationSaving(false) }
  }
  const visible = useMemo(() => orders.filter((order) => (filter === 'All' || order.status === filter) && `${order.reference} ${order.customerName} ${order.customerPhone}`.toLowerCase().includes(query.trim().toLowerCase())).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [orders, filter, query])
  const accepted = orders.filter((order) => order.status === 'Accepted')
  const pendingValue = pending.reduce((sum, order) => sum + (amountOf(order) ?? 0), 0)

  useEffect(() => {
    const refresh = async () => {
      try {
        const response = await fetch('/api/pending-orders', { cache: 'no-store' })
        if (!response.ok) throw new Error('Procurement requests are unavailable')
        const serverRows = await response.json() as PendingOrder[]
        const [localRows, queued] = await Promise.all([readLocalCollection<PendingOrder>('pendingOrders').catch(() => []), listQueuedOperations().catch(() => [])])
        const localById = new Map(localRows.map((row) => [row.id, row]))
        const active = queued.filter((operation) => operation.type.startsWith('pending-order.') && operation.status !== 'synchronized')
        const merged = serverRows.map((row) => {
          const local = localById.get(row.id)
          const localOps = active.filter((operation) => operation.recordId === row.id)
          if (!local || !localOps.length) return row
          if (localOps.some((operation) => operation.type === 'pending-order.accept' || operation.type === 'pending-order.reject' || operation.type === 'pending-order.create' || operation.type === 'pending-order.reconcile-amount')) return local
          const queuedPayments = (local.payments ?? []).filter((payment) => payment.syncStatus === 'Pending Sync' || payment.syncStatus === 'Sync Failed')
          const known = new Set((row.payments ?? []).map((payment) => payment.id))
          return { ...row, payments: [...(row.payments ?? []), ...queuedPayments.filter((payment) => !known.has(payment.id))] }
        })
        for (const local of localRows) if (!serverRows.some((row) => row.id === local.id) && active.some((operation) => operation.recordId === local.id)) merged.push(local)
        setOrders(merged)
      } catch {
        const rows = await readLocalCollection<PendingOrder>('pendingOrders').catch(() => [])
        if (rows.length) setOrders(rows)
      }
    }
    const changed = () => void refresh()
    window.addEventListener('electric-house-queue-changed', changed)
    return () => window.removeEventListener('electric-house-queue-changed', changed)
  }, [setOrders])

  useEffect(() => {
    if (!selected) return
    const latest = orders.find((order) => order.id === selected.id)
    if (latest && latest !== selected) setSelected(latest)
  }, [orders, selected])

  const addPayment = async () => {
    if (!selected || paymentLock.current) return
    const value = Number(paymentAmount), amountMinor = Math.round(value * 100), amount = amountOf(selected)
    const allPaid = paymentTotal(selected, true)
    const availableForAdditional = amount === null ? 0 : amount - allPaid
    if (!amount || !Number.isFinite(value) || !Number.isSafeInteger(amountMinor) || amountMinor <= 0 || Math.abs(value * 100 - amountMinor) > 0.000001 || amountMinor > availableForAdditional) {
      setError(amount === null ? 'This legacy request has no recorded amount and must be reconciled before taking payment.' : 'Payment must be greater than zero and cannot exceed the remaining amount.')
      return
    }
    paymentLock.current = true; setPaymentSaving(true); setError(''); setPaymentNotice('')
    const paymentId = crypto.randomUUID(), createdAt = new Date().toISOString()
    const payment: PendingOrderPayment = { id: paymentId, amountMinor, createdAt, createdByUserId: user?.userId ?? 'env-admin', createdByEmail: user?.email ?? 'Current user', createdByRole: user?.role ?? 'admin', syncStatus: 'Pending Sync' }
    const updated: PendingOrder = { ...selected, payments: [...(selected.payments ?? []), payment], localPending: true }
    const payload = { paymentId, amountMinor }, target = `/api/pending-orders/${encodeURIComponent(selected.id)}/payments`
    const queuePayment = async () => {
      const queue = await listQueuedOperations()
      const dependencies = queue.filter((operation) => operation.recordId === selected.id && operation.type.startsWith('pending-order.') && operation.status !== 'synchronized').map((operation) => operation.id)
      await saveLocalRecordAndOperation('pendingOrders', selected.id, updated, { id: paymentId, type: 'pending-order.payment', label: `Payment for ${selected.reference}`, target, method: 'POST', payload, recordCollection: 'pendingOrders', recordId: selected.id, ...(dependencies.length ? { dependsOn: dependencies } : {}) })
      window.dispatchEvent(new Event('electric-house-queue-changed'))
    }
    try {
      let response: Response | null = null
      if (shouldAttemptServerRequest() && !selected.localPending) {
        try { response = await fetch(target, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }) }
        catch (cause) { if (!(cause instanceof TypeError)) throw cause }
      }
      if (!response) await queuePayment()
      else if (response.ok) {
        const result = await response.json() as { order: PendingOrder }
        await writeLocalRecord('pendingOrders', selected.id, result.order, false)
        setOrders((current) => current.map((order) => order.id === selected.id ? result.order : order))
        setSelected(result.order)
      } else if (await shouldQueueAfterServerFailure(response)) await queuePayment()
      else { const result = await response.json().catch(() => null); throw new Error(result?.message ?? 'Payment could not be saved.') }
      if (!response || !response.ok) {
        setOrders((current) => current.map((order) => order.id === updated.id ? updated : order))
        setSelected(updated)
        setPaymentNotice('Payment saved on this device and awaiting synchronization. It does not count toward acceptance until confirmed.')
      } else setPaymentNotice('Payment confirmed and balance updated.')
      setPaymentAmount('')
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Payment could not be saved.') }
    finally { paymentLock.current = false; setPaymentSaving(false) }
  }

  const confirmAction = async () => {
    if (!selected || !confirm || lock.current) return
    if (confirm === 'accept') {
      const amount = amountOf(selected)
      if (amount === null) { setError('This legacy request has no recorded amount. Reconcile it before acceptance.'); return }
      if (hasUnconfirmedPayment(selected)) { setError('Wait for queued payments to synchronize before accepting this request.'); return }
      if (paymentTotal(selected, false) !== amount) { setError('The full amount must be confirmed before accepting this request.'); return }
    }
    lock.current = true
    setSaving(true); setError(''); setNotice('')
    const action = confirm
    const operationId = crypto.randomUUID()
    const saleId = action === 'accept' ? crypto.randomUUID() : undefined
    const actionAt = new Date().toISOString()
    const operationHistory = { at: actionAt, actor: user?.email ?? 'You (this device)', event: action === 'accept' ? 'Procurement request accepted' : 'Procurement request rejected', ...(action === 'reject' && reason.trim() ? { detail: reason.trim() } : {}) }
    const sale: Sale | undefined = action === 'accept' ? {
      id: saleId!,
      receiptNumber: `LOCAL-${saleId!.slice(0, 8).toUpperCase()}`,
      businessName: workspace,
      currency,
      createdAt: new Date().toISOString(),
      items: selected.items.map((line) => ({ productId: line.productId, name: line.name, sku: line.sku, barcode: line.barcode ?? '', quantity: line.quantity, unitPriceMinor: line.unitPriceMinor, lineTotalMinor: line.lineTotalMinor })),
      subtotalMinor: selected.totalMinor, discountMinor: 0, taxMinor: 0, totalMinor: selected.totalMinor,
      payment: { method: 'cash', status: 'paid', amountTenderedMinor: selected.totalMinor, changeMinor: 0 },
      customerName: selected.customerName, customerPhone: selected.customerPhone,
      pendingOrderId: selected.id, pendingOrderReference: selected.reference,
      localPending: true,
    } : undefined
    const payload = { orderId: selected.id, action, operationId, ...(saleId ? { saleId } : {}), reason: action === 'reject' ? reason.trim() : '', items: selected.items.map((line) => ({ productId: line.productId, quantity: line.quantity })) }
    const saveLocally = async () => {
      const queue = await listQueuedOperations()
      const productIds = new Set(selected.items.map((line) => line.productId))
      const dependencies = queue.filter((item) => {
        if (item.status === 'synchronized') return false
        const affected = new Set<number>()
        if (item.type.startsWith('product.') && typeof item.recordId === 'number') affected.add(item.recordId)
        if (typeof item.payload.productId === 'number') affected.add(item.payload.productId)
        for (const key of ['items', 'lines']) {
          const rows = item.payload[key]
          if (Array.isArray(rows)) for (const row of rows) if (row && typeof row === 'object' && 'productId' in row && typeof row.productId === 'number') affected.add(row.productId)
        }
        return (item.recordId === selected.id && item.type.startsWith('pending-order.')) || ([...productIds].some((id) => affected.has(id)) && /^(product\.|store\.receipt\.|transfer\.|pending-order\.|sale\.)/.test(item.type))
      }).map((item) => item.id)
      const updated: PendingOrder = { ...selected, status: action === 'accept' ? 'Accepted' : 'Rejected', ...(sale ? { sale } : {}), ...(action === 'reject' ? { rejectedAt: actionAt, rejectedByEmail: user?.email, rejectedByRole: user?.role, settlementStatus: paymentTotal(selected, true) > 0 ? 'Refund review required' : 'No funds collected' } : {}), ...(action === 'reject' && reason.trim() ? { rejectionReason: reason.trim() } : {}), history: [...selected.history, operationHistory], localPending: true }
      const stockUpdates = await savePendingOrderAndOperation(updated, { id: operationId, type: `pending-order.${action}`, label: `${action === 'accept' ? 'Accept' : 'Reject'} ${selected.reference}`, target: '/api/pending-orders', method: 'PATCH', payload, ...(dependencies.length ? { dependsOn: dependencies } : {}), recordCollection: 'pendingOrders', recordId: selected.id }, action, 0, sale)
      if (stockUpdates.length) setProducts((current) => current.map((product) => stockUpdates.find((item) => item.id === product.id) as Product ?? product))
      return updated
    }
    try {
      const queue = await listQueuedOperations()
      const productIds = new Set(selected.items.map((line) => line.productId))
      const earlierOrderOperations = queue.filter((item) => {
        if (item.status === 'synchronized') return false
        const affected = new Set<number>()
        if (item.type.startsWith('product.') && typeof item.recordId === 'number') affected.add(item.recordId)
        if (typeof item.payload.productId === 'number') affected.add(item.payload.productId)
        for (const key of ['items', 'lines']) {
          const rows = item.payload[key]
          if (Array.isArray(rows)) for (const row of rows) if (row && typeof row === 'object' && 'productId' in row && typeof row.productId === 'number') affected.add(row.productId)
        }
        return (item.recordId === selected.id && item.type.startsWith('pending-order.')) || ([...productIds].some((id) => affected.has(id)) && /^(product\.|store\.receipt\.|transfer\.|pending-order\.|sale\.)/.test(item.type))
      })
      let updated: PendingOrder
      if (!selected.localPending && earlierOrderOperations.length === 0 && shouldAttemptServerRequest()) {
        let response: Response | null = null
        try { response = await fetch('/api/pending-orders', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }) }
        catch (error) { if (!(error instanceof TypeError)) throw error }
        const result = response ? await response.json().catch(() => null) : null
        if (response?.ok && result?.order) {
          updated = result.order as PendingOrder
          if (Array.isArray(result.inventory)) {
            setProducts((current) => current.map((product) => result.inventory.find((item: Product) => item.id === product.id) ?? product))
          }
          try {
            await writeLocalRecord('pendingOrders', updated.id, updated, false)
            if (result.sale) await writeLocalRecord('sales', (result.sale as Sale).id, result.sale, false)
            if (Array.isArray(result.inventory)) for (const product of result.inventory) if (product && typeof product.id === 'number') await writeLocalRecord('products', product.id, product, false)
          } catch (cacheError) { console.warn('Order action was confirmed by the server, but its local cache could not be refreshed:', cacheError) }
        } else if (response) {
          throw new Error(typeof result?.message === 'string' ? result.message : `Order action failed (${response.status})`)
        } else updated = await saveLocally()
      } else updated = await saveLocally()
      setOrders((current) => current.map((order) => order.id === updated.id ? updated : order))
      setSelected(updated); setConfirm(null); setReason('')
      const savedLocally = updated.localPending === true
      setNotice(savedLocally ? `Order ${updated.reference} saved on this device · waiting for Sync Now.` : `Order ${updated.reference} ${action === 'accept' ? 'accepted and payment confirmed' : 'rejected'} by the server.`)
      onActivity(savedLocally ? `Pending order ${action} saved locally` : `Pending order ${action} confirmed`, `${updated.reference} · ${updated.customerName} · ${money(updated.totalMinor / 100, currency)}`)
      window.dispatchEvent(new Event('electric-house-queue-changed'))
      if (action === 'accept' && !savedLocally && updated.sale) {
  void onPrint(updated.sale).catch((printError) => {
    console.warn('Order was accepted, but automatic receipt printing failed:', printError)
  })
}
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Order action could not be saved')
    } finally { lock.current = false; setSaving(false) }
  }

  return <div className="pending-orders-page">
    {notice && <p className="offline-note" role="status">{notice}</p>}
    <div className="stat-grid pending-order-stats">
      <article className="stat-card"><span>Open requests</span><strong>{pending.length}</strong></article>
      <article className="stat-card"><span>Recorded expected amount</span><strong>{money(pendingValue / 100, currency)}</strong></article>
      <article className="stat-card"><span>Accepted</span><strong>{accepted.length}</strong></article>
      <article className="stat-card"><span>Rejected</span><strong>{orders.filter((order) => order.status === 'Rejected').length}</strong></article>
    </div>
    <section className="panel pending-orders-panel">
      <div className="pending-orders-toolbar"><label className="returns-search"><Search /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search name, phone or reference" /></label><div className="pending-order-filters">{(['All', 'Pending', 'Accepted', 'Rejected'] as Filter[]).map((value) => <button type="button" key={value} className={filter === value ? 'active' : ''} onClick={() => setFilter(value)}>{value}</button>)}</div></div>
      {visible.length ? <div className="pending-order-grid">{visible.map((order) => { const amount = amountOf(order); const paid = paymentTotal(order, false); const balance = amount === null ? null : Math.max(0, amount - paid); return <button type="button" key={order.id} className="pending-order-card" onClick={() => { setSelected(order); setError(''); setPaymentNotice(''); setConfirm(null) }}><div className="pending-order-card-top"><span className={`pending-order-badge ${order.status.toLowerCase()}`}>{order.status}{order.localPending ? ' · Local' : ''}</span><small>{new Date(order.createdAt).toLocaleString()}</small></div><strong>{order.customerName || 'Legacy request'}</strong><span>{order.customerPhone || 'No phone provided'} · {order.reference}</span><div className="pending-order-card-bottom"><span><Package /> {order.items.length} item{order.items.length === 1 ? '' : 's'}</span><b>{amount === null ? 'Legacy · amount unavailable' : money(amount / 100, currency)}</b></div><small>{balance === null ? 'Payment status unavailable' : `${money(paid / 100, currency)} paid · ${money(balance / 100, currency)} outstanding`}</small></button> })}</div> : <div className="empty"><Clock3 /><b>{query || filter !== 'All' ? 'No matching procurement records' : 'No procurement records yet'}</b><span>Use Procure in the POS Cart to submit a request.</span></div>}
    </section>
    {selected && <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setSelected(null)}><section className="modal pending-order-modal" role="dialog" aria-modal="true" aria-labelledby="procurement-detail-title"><div className="modal-header"><div><div className="eyebrow">{selected.reference}</div><h2 id="procurement-detail-title">Procurement</h2></div><button className="icon-button" onClick={() => setSelected(null)} aria-label="Close procurement details"><X /></button></div><div className="pending-order-detail">
      {(() => { const amount = amountOf(selected), confirmed = paymentTotal(selected, false), queued = paymentTotal(selected, true) - confirmed, balance = amount === null ? null : Math.max(0, amount - confirmed); return <>
        <div className="pending-order-detail-summary"><div><small>Name</small><b>{selected.customerName || 'Legacy request'}</b><span>{selected.customerPhone || 'Phone unavailable'}</span></div><div><small>Payment status</small><b className={`pending-order-badge ${selected.status.toLowerCase()}`}>{amount === null ? 'Legacy amount unavailable' : balance === 0 ? 'Paid' : confirmed > 0 ? 'Partially paid' : 'Unpaid'}</b></div><div><small>Date created</small><b>{new Date(selected.createdAt).toLocaleString()}</b></div></div>
        <div className="debt-original-summary"><div><span>Total procurement amount</span><b>{amount === null ? 'Amount unavailable' : money(amount / 100, currency)}</b></div><div><span>Total paid</span><b>{money(confirmed / 100, currency)}</b></div><div><span>Outstanding balance</span><b>{balance === null ? 'Unavailable' : money(balance / 100, currency)}</b></div><div><span>Payment status</span><b>{amount === null ? 'Unavailable' : balance === 0 ? 'Fully paid' : confirmed > 0 ? 'Part paid' : 'Unpaid'}</b></div></div>
        {queued > 0 && <p className="offline-note" role="status">{money(queued / 100, currency)} payment pending synchronization. It is not included in confirmed paid.</p>}
      </> })()}
      <div className="table-wrap"><table><thead><tr><th>Product</th><th>Quantity</th><th>Unit price</th><th>Line total</th></tr></thead><tbody>{selected.items.map((line) => <tr key={line.productId}><td>{line.name}<small>{line.sku}</small></td><td>{line.quantity}</td><td>{money(line.unitPriceMinor / 100, currency)}</td><td>{money(line.lineTotalMinor / 100, currency)}</td></tr>)}</tbody></table></div>
      <div className="pending-order-total"><span>Cart value</span><b>{money(selected.totalMinor / 100, currency)}</b></div>
      <h3>Part payments</h3>
      <div className="payment-list">
        {(selected.payments ?? []).length ? (selected.payments ?? []).map((payment) => <div className="editable-row debt-payment-readonly" key={payment.id}><input type="text" aria-label="Part payment amount" value={money(payment.amountMinor / 100, currency)} readOnly /><span>{new Date(payment.createdAt).toLocaleString()}{payment.syncStatus ? ` · ${payment.syncStatus}` : ''}<small className="block">{payment.createdByEmail} · {payment.createdByRole}</small></span></div>) : <p className="text-sm text-slate-500">No part payments recorded.</p>}
      </div>
      {selected.status === 'Pending' && amountOf(selected) !== null && (() => {
        const balance = Math.max(0, amountOf(selected)! - paymentTotal(selected, true))
        const entered = Number(paymentAmount)
        const enteredMinor = Math.round(entered * 100)
        const validEntry = paymentAmount.trim() !== '' && Number.isFinite(entered) && Number.isSafeInteger(enteredMinor) && enteredMinor > 0 && Math.abs(entered * 100 - enteredMinor) < 0.000001
        const remaining = Math.max(0, balance - (validEntry ? enteredMinor : 0))
        return <div className="debt-add-payment">
          <label>Part payment amount<input aria-label="Part payment amount" type="number" min="0.01" step="0.01" max={balance / 100} value={paymentAmount} onChange={(event) => setPaymentAmount(event.target.value)} placeholder="Enter payment amount" disabled={paymentSaving || balance <= 0} /></label>
          <small>Balance after this payment: {money(remaining / 100, currency)}</small>
          <button className="secondary-button" type="button" disabled={paymentSaving || balance <= 0} onClick={() => void addPayment()}>{paymentSaving ? 'Saving…' : 'Add part payment'}</button>
        </div>
      })()}
      {selected.status === 'Pending' && amountOf(selected) === null && (user?.role === 'admin' || user?.role === 'manager') && <section className="rounded-xl border border-amber-200 bg-amber-50 p-4"><h3>Reconcile legacy amount</h3><p className="text-sm text-slate-600">This older request has no saved financial amount. Record the verified amount and explain its source before payments or acceptance can continue.</p><div className="flex flex-wrap items-end gap-2"><label className="form-field">Verified amount<input aria-label="Verified legacy amount" type="number" min="0.01" step="0.01" value={reconciliationAmount} onChange={(event) => setReconciliationAmount(event.target.value)} disabled={reconciliationSaving} /></label><label className="form-field min-w-56 flex-1">Reconciliation reason<input aria-label="Reconciliation reason" value={reconciliationReason} onChange={(event) => setReconciliationReason(event.target.value)} maxLength={500} disabled={reconciliationSaving} /></label><button className="secondary-button" type="button" onClick={() => void reconcileAmount()} disabled={reconciliationSaving}>{reconciliationSaving ? 'Saving…' : 'Reconcile amount'}</button></div></section>}
      {paymentNotice && <p className="offline-note" role="status">{paymentNotice}</p>}
      <h3>Procurement activity</h3><ol className="pending-order-history">{selected.history.map((item, index) => <li key={`${item.at}-${index}`}><b>{item.event}</b><span>{item.actor} · {new Date(item.at).toLocaleString()}{item.detail ? ` · ${item.detail}` : ''}</span></li>)}</ol>
      {selected.settlementStatus && <p className="offline-note">Settlement: {selected.settlementStatus}{selected.rejectedByEmail ? ` · rejected by ${selected.rejectedByEmail}` : ''}{selected.rejectedAt ? ` · ${new Date(selected.rejectedAt).toLocaleString()}` : ''}</p>}
      {selected.rejectionReason && <p className="offline-note">Rejection reason: {selected.rejectionReason}</p>}{error && <p className="field-error" role="alert">{error}</p>}
      {confirm && <div className="pending-order-confirm"><ShieldAlert /><p>{confirm === 'accept' ? <>Accept <b>{selected.reference}</b> for <b>{selected.customerName}</b> after confirming full payment of <b>{amountOf(selected) === null ? 'an unavailable legacy amount' : money(amountOf(selected)! / 100, currency)}</b>? Existing stock acceptance rules will apply once.</> : <>Reject <b>{selected.reference}</b> for <b>{selected.customerName}</b>? Any recorded payments will remain and be flagged for refund review.</>}</p>{confirm === 'reject' && <label>Optional rejection reason<textarea maxLength={500} rows={2} value={reason} onChange={(event) => setReason(event.target.value)} /></label>}<div className="modal-actions"><button className="secondary-button" type="button" onClick={() => setConfirm(null)} disabled={saving}>Cancel</button><button className="primary-button" type="button" onClick={() => void confirmAction()} disabled={saving}>{saving ? 'Saving…' : confirm === 'accept' ? 'Confirm acceptance' : 'Confirm rejection'}</button></div></div>}
      {selected.status === 'Pending' && !confirm && <div className="pending-order-actions"><button className="secondary-button" type="button" onClick={() => { setConfirm('reject'); setError('') }}><X /> Reject request</button><button className="primary-button" type="button" onClick={() => { setConfirm('accept'); setError('') }} disabled={amountOf(selected) === null || paymentTotal(selected, false) !== amountOf(selected) || hasUnconfirmedPayment(selected)}><Check /> Accept request</button></div>}
      {selected.status === 'Accepted' && selected.sale && <button className="primary-button" onClick={() => void onPrint(selected.sale!)}><Printer /> Print receipt</button>}
    </div></section></div>}
  </div>
}
