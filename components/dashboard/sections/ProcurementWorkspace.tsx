'use client'

import { PendingOrdersSection } from './PendingOrdersSection'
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
  return <PendingOrdersSection
    orders={props.orders}
    setOrders={props.setOrders}
    setProducts={props.setProducts}
    currency={props.currency}
    workspace={props.workspace}
    user={props.user}
    onPrint={props.onPrint}
    onActivity={props.onActivity}
  />
}
