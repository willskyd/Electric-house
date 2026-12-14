'use client'

import { useState } from 'react'
import { PendingOrdersSection } from './PendingOrdersSection'
import { ProcurementSection } from './ProcurementSection'
import type { PendingOrder, Product, Sale } from '../types'

export function ProcurementWorkspace(props: {
  orders: PendingOrder[]
  setOrders: React.Dispatch<React.SetStateAction<PendingOrder[]>>
  products: Product[]
  setProducts: React.Dispatch<React.SetStateAction<Product[]>>
  currency: string
  workspace: string
  user: { email: string; userId?: string; role: 'admin' | 'manager' | 'salesperson' } | null
  onPrint: (sale: Sale) => Promise<void>
  onActivity: (text: string, detail: string) => void
  onInventoryChanged: () => Promise<void>
}) {
  const [tab, setTab] = useState<'requests' | 'stock'>('requests')
  const canManageStockPurchases = props.user?.role === 'admin' || props.user?.role === 'manager'
  return <section>
    {canManageStockPurchases && <div className="mb-4 flex gap-2" role="tablist" aria-label="Procurement records">
      <button type="button" role="tab" aria-selected={tab === 'requests'} className={tab === 'requests' ? 'primary-button' : 'secondary-button'} onClick={() => setTab('requests')}>Customer requests</button>
      <button type="button" role="tab" aria-selected={tab === 'stock'} className={tab === 'stock' ? 'primary-button' : 'secondary-button'} onClick={() => setTab('stock')}>Stock purchases</button>
    </div>}
    {tab === 'requests' || !canManageStockPurchases
      ? <PendingOrdersSection orders={props.orders} setOrders={props.setOrders} setProducts={props.setProducts} currency={props.currency} workspace={props.workspace} user={props.user} onPrint={props.onPrint} onActivity={props.onActivity} />
      : <ProcurementSection products={props.products} currency={props.currency} user={props.user} onInventoryChanged={props.onInventoryChanged} />}
  </section>
}
