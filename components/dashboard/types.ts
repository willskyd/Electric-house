export type Section = 'Overview' | 'Stocks' | 'New Stocks' | 'Expenses' | 'Store' | 'Transfers' | 'Debt' | 'Paid' | 'Pending' | 'Returns' | 'Sync Center' | 'Settings' | 'Team members' | 'Inbox' | 'POS'

export type Product = {
  id: number
  name: string
  model: string
  sku: string
  barcode?: string
  category: string
  stock: number
  price: number
  costPrice?: number | null
  status: string
  revision?: number
  reservedStock?: number
}

export type StoreReceivingRecord = {
  id: string
  reference: string
  productId: number
  productName: string
  sku: string
  barcode: string
  supplier: string
  receivedAt: string
  cartons: number
  individualUnits: number
  unitsPerCarton: number | null
  totalUnits: number | null
  stockUnits?: number
  deliveryReference: string
  notes: string
  status: 'Recorded'
  createdAt: string
  updatedAt?: string
  revision?: number
  stockAdjusted?: boolean
  history?: Array<{ at: string; previous: Record<string, unknown>; next: Record<string, unknown>; stockDeltaUnits: number }>
}

export type PrototypeBranch = {
  id: string
  name: string
  createdAt: string
  revision?: number
}

export type PrototypeTransferLine = {
  productId: number
  productName: string
  sku: string
  barcode: string
  unit: 'units' | 'cartons'
  quantity: number
  unitsPerCarton?: number | null
  stockUnits: number
  manualSourceText?: string
}

export type PrototypeTransfer = {
  id: string
  reference: string
  transferDate: string
  destinationBranchId: string
  destinationNameAtTransfer: string
  sourceLocation: string
  lines: PrototypeTransferLine[]
  manualItems: string
  notes: string
  status: 'Recorded'
  createdAt: string
  updatedAt?: string
  revision?: number
  history?: Array<{ at: string; previous: Record<string, unknown>; next: Record<string, unknown>; stockAdjustments: Array<{ productId: number; deltaUnits: number }> }>
}

export type DebtItem = {
  name: string
  productId?: number
  sku?: string
  quantity?: number
  unitPrice?: number
  unitPriceMinor?: number
  stockUnits?: number
  price: number
  date?: string
}

export type Payment = {
  id: number | string
  amount: number
  date: string
}

export type Debt = {
  id: number | string
  customer: string
  invoice: string
  receiptNumber?: string
  items: DebtItem[]
  amount: number
  payments: Payment[]
  due: string
  createdAt: string
  stockAdjusted?: boolean
  paidAt?: string
  revision?: number
  syncStatus?: 'Pending Sync' | 'Synced' | 'Sync Failed'
}

export type Activity = {
  id: number
  text: string
  detail?: string
  time: string
  read?: boolean
  type?: 'debt' | 'payment' | 'stock' | 'product' | 'system'
  amount?: number
  currency?: string
  customer?: string
  invoice?: string
  product?: string
  quantity?: number
  remaining?: number
}

export type Receipt = {
  id: number
  name: string
  model: string
  quantity: number
  invoice: string
  date: string
  revision?: number
}

export type SaleLine = {
  productId: number
  name: string
  sku: string
  barcode: string
  quantity: number
  unitPriceMinor: number
  lineTotalMinor: number
}

export type Sale = {
  id: string
  receiptNumber: string
  businessName: string
  currency: string
  createdAt: string
  items: SaleLine[]
  subtotalMinor: number
  discountMinor: number
  discountType?: 'percentage' | 'fixed'
  discountValue?: number
  taxMinor: number
  totalMinor: number
  payment: {
    method: 'cash' | 'transfer' | 'cash+transfer' | 'debt-settlement'
    status: 'paid'
    amountTenderedMinor: number
    changeMinor: number
    cashReceivedMinor?: number
    transferReceivedMinor?: number
  }
  customerName?: string
  customerPhone?: string
  pendingOrderId?: string
  pendingOrderReference?: string
  localPending?: boolean
  sourceType?: 'debt-settlement'
  debtId?: string
}

export type PendingOrderStatus = 'Pending' | 'Accepted' | 'Rejected'
export type PendingOrderPayment = { id: string; amountMinor: number; createdAt: string; createdByUserId?: string; createdByEmail: string; createdByRole: 'admin' | 'manager' | 'salesperson'; syncStatus?: 'Pending Sync' | 'Synced' | 'Sync Failed' }
export type PendingOrderLine = { productId: number; name: string; sku: string; barcode?: string; quantity: number; unitPriceMinor: number; lineTotalMinor: number }
export type PendingOrder = {
  id: string
  reference: string
  status: PendingOrderStatus
  customerName: string
  customerPhone: string
  createdAt: string
  items: PendingOrderLine[]
  subtotalMinor: number
  totalMinor: number
  amountMinor?: number
  totalPaidMinor?: number
  outstandingMinor?: number
  paymentStatus?: 'Unpaid' | 'Partially paid' | 'Paid' | 'Legacy amount unavailable'
  payments?: PendingOrderPayment[]
  settlementStatus?: 'No funds collected' | 'Refund review required'
  amountReconciliation?: { amountMinor: number; reason: string; at: string | Date; userId?: string; email: string; role: 'admin' | 'manager' }
  rejectedAt?: string
  rejectedByEmail?: string
  rejectedByRole?: 'admin' | 'manager' | 'salesperson'
  history: Array<{ at: string; actor: string; event: string; detail?: string }>
  sale?: Sale
  rejectionReason?: string
  localPending?: boolean
}
