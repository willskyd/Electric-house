'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Barcode, CalendarDays, Check, Clock3, FileDown, Minus, Plus, Printer, Search, ShoppingCart, Trash2, X } from 'lucide-react'
import { DayPicker } from 'react-day-picker'
import type { Debt, PendingOrder, Product, Sale } from './types'
import { money } from './utils'
import { listQueuedOperations, readLocalCollection, saveOfflineSaleAndOperation, savePendingOrderAndOperation, shouldAttemptServerRequest, shouldQueueAfterServerFailure, writeLocalRecord } from '@/lib/offline-queue'

type PosUser = {
  email: string
  role: "admin" | "manager" | "salesperson"
  userId?: string
}

type CartLine = { product: Product; quantity: number;  unitPriceMinor: number }
type PendingCheckout = {
  idempotencyKey: string
  items: {
    productId: number
    quantity: number
    unitPriceMinor: number
  }[]
  cashTendered: number
  cashReceived: number
  transferReceived: number
  cashSelected: boolean
  transferSelected: boolean
  discountType: 'percentage' | 'fixed'
  discountValue: number
  customerName: string
  customerPhone: string
}
type PrintRequest = { sale: Sale; token: number }

type UnitsPrintRequest = {
  items: UnitsReport['items']
  totalUnits: number
  productCount: number
  from: Date
  to: Date
  workspace: string
  currency: string
  printedAt: string
}

function moneyMinor(amount: number, currency: string) {
  return money(amount / 100, currency)
}

function formatSaleDate(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

function normalizeCode(value: string) {
  return value.trim()
}

function availableStock(product: Product) {
  return Math.max(0, product.stock - Number(product.reservedStock ?? 0))
}

function isSaleLine(value: unknown): boolean {
  return typeof value === 'object' && value !== null &&
    'productId' in value && typeof value.productId === 'number' && Number.isSafeInteger(value.productId) &&
    'name' in value && typeof value.name === 'string' &&
    'sku' in value && typeof value.sku === 'string' &&
    'barcode' in value && typeof value.barcode === 'string' &&
    'quantity' in value && typeof value.quantity === 'number' &&
    'unitPriceMinor' in value && typeof value.unitPriceMinor === 'number' &&
    'lineTotalMinor' in value && typeof value.lineTotalMinor === 'number'
}

function isSale(value: unknown): value is Sale {
  if (typeof value !== 'object' || value === null) return false
  if (!('id' in value) || typeof value.id !== 'string' || !('receiptNumber' in value) || typeof value.receiptNumber !== 'string' ||
    !('businessName' in value) || typeof value.businessName !== 'string' || !('currency' in value) || typeof value.currency !== 'string' ||
    !('createdAt' in value) || typeof value.createdAt !== 'string' || !('items' in value) || !Array.isArray(value.items) || !value.items.every(isSaleLine) ||
    !('subtotalMinor' in value) || typeof value.subtotalMinor !== 'number' || !('discountMinor' in value) || typeof value.discountMinor !== 'number' ||
    !('taxMinor' in value) || typeof value.taxMinor !== 'number' || !('totalMinor' in value) || typeof value.totalMinor !== 'number' ||
    !('payment' in value) || typeof value.payment !== 'object' || value.payment === null) return false
  const payment = value.payment
  return 'method' in payment && ['cash', 'transfer', 'cash+transfer', 'debt-settlement'].includes(String(payment.method)) && 'status' in payment && payment.status === 'paid' &&
    'amountTenderedMinor' in payment && typeof payment.amountTenderedMinor === 'number' &&
    'changeMinor' in payment && typeof payment.changeMinor === 'number'
}

function isSaleList(value: unknown): value is Sale[] {
  return Array.isArray(value) && value.every(isSale)
}

type SalesPage = { sales: Sale[]; total: number; hasMore: boolean; nextCursor: string | null; summary: { saleCount: number; totalMinor: number; unitsSold: number } }

function isSalesPage(value: unknown): value is SalesPage {
  return typeof value === 'object' && value !== null && 'sales' in value && isSaleList(value.sales) &&
    'total' in value && typeof value.total === 'number' && 'hasMore' in value && typeof value.hasMore === 'boolean' &&
    'nextCursor' in value && (typeof value.nextCursor === 'string' || value.nextCursor === null) &&
    'summary' in value && typeof value.summary === 'object' && value.summary !== null &&
    'saleCount' in value.summary && typeof value.summary.saleCount === 'number' &&
    'totalMinor' in value.summary && typeof value.summary.totalMinor === 'number' &&
    'unitsSold' in value.summary && typeof value.summary.unitsSold === 'number'
}

type SalesPreset = 'today' | 'yesterday' | 'this-week' | 'last-week' | 'this-month' | 'last-month' | 'custom'
type UnitsReportPreset = 'today' | 'custom'
type DailyMoneySummary = { partPaymentsReceivedMinor: number; cashReceivedMinor: number; transferReceivedMinor: number; discountMinor: number; changeMinor: number; totalSalesMinor: number; expensesMinor: number; cashExpensesMinor: number; transferExpensesMinor: number; expectedPhysicalCashMinor: number; confirmedSaleIds?: string[]; confirmedExpenseIds?: string[]; confirmedDebtPaymentIds?: string[]; confirmedProcurementPaymentIds?: string[]; id?: string }

type UnitsReport = {
  items: { productId: number; name: string; quantitySold: number }[]
  totalUnits: number
  productCount: number
}

function isUnitsReport(value: unknown): value is UnitsReport {
  return typeof value === 'object' && value !== null &&
    'items' in value && Array.isArray(value.items) &&
    value.items.every((item) =>
      typeof item === 'object' && item !== null &&
      'productId' in item && typeof item.productId === 'number' &&
      'name' in item && typeof item.name === 'string' &&
      'quantitySold' in item && typeof item.quantitySold === 'number'
    ) &&
    'totalUnits' in value && typeof value.totalUnits === 'number' &&
    'productCount' in value && typeof value.productCount === 'number'
}

function localMidnight(value: Date) { return new Date(value.getFullYear(), value.getMonth(), value.getDate()) }

function salesRange(preset: SalesPreset, customFrom: string, customTo: string): { from: Date | null; to: Date | null } | null {
  const today = localMidnight(new Date())
  const nextDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1)
  if (preset === 'custom') {
    const parse = (value: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
      const [year, month, day] = value.split('-').map(Number)
      const date = new Date(year, month - 1, day)
      return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null
    }
    const from = customFrom ? parse(customFrom) : null
    const toDay = customTo ? parse(customTo) : null
    if ((customFrom && !from) || (customTo && !toDay) || (from && toDay && from > toDay)) return null
    return { from, to: toDay ? nextDay(toDay) : null }
  }
  if (preset === 'today') return { from: today, to: nextDay(today) }
  if (preset === 'yesterday') { const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1); return { from: start, to: today } }
  const weekday = (today.getDay() + 6) % 7
  const weekStart = new Date(today.getFullYear(), today.getMonth(), today.getDate() - weekday)
  if (preset === 'this-week') return { from: weekStart, to: nextDay(today) }
  if (preset === 'last-week') return { from: new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() - 7), to: weekStart }
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1)
  if (preset === 'this-month') return { from: monthStart, to: nextDay(today) }
  return { from: new Date(today.getFullYear(), today.getMonth() - 1, 1), to: monthStart }
}

export function PosCart({
  active,
  products,
  user,
  productsLoading,
  productsError,
  currency,
  workspace,
  lowStockThreshold,
  onRefreshProducts,
  onLocalSale,
  onOpen,
  onOrderCreated,
  onRegisterPrint,
}: {
  active: boolean
  products: Product[]
  user: PosUser | null
  productsLoading: boolean
  productsError: string
  currency: string
  workspace: string
  lowStockThreshold: number
  onRefreshProducts: () => Promise<Product[]>
  onLocalSale: (products: Product[]) => void
  onOpen: () => void
  onOrderCreated: (order: PendingOrder) => void
  onRegisterPrint: (print: (sale: Sale) => Promise<void>) => void
}) {
  const isSalesperson = user?.role === "salesperson"
  const [cart, setCart] = useState<CartLine[]>([])
  const cartRef = useRef<CartLine[]>([])
  const [quantityDrafts, setQuantityDrafts] = useState<Record<number, string>>({})
  const [unitPriceDrafts, setUnitPriceDrafts] = useState<Record<number, string>>({})
  const [barcode, setBarcode] = useState('')
  const [query, setQuery] = useState('')
  const [message, setMessage] = useState('')
  const [scannerReady, setScannerReady] = useState(false)
  const [cashTendered, setCashTendered] = useState('')
  const [transferTendered, setTransferTendered] = useState('')
  const [cashSelected, setCashSelected] = useState(false)
  const [transferSelected, setTransferSelected] = useState(false)
  const [discountType, setDiscountType] = useState<'percentage' | 'fixed'>('percentage')
  const [discountValue, setDiscountValue] = useState('')
  const [paymentSelectionError, setPaymentSelectionError] = useState(false)
  const paymentMethodsRef = useRef<HTMLDivElement>(null)
  const [customerName, setCustomerName] = useState('')
  const [customerPhone, setCustomerPhone] = useState('')
  const [supplyAmount, setSupplyAmount] = useState('')
  const customerNameInput = useRef<HTMLInputElement>(null)
  const customerPhoneInput = useRef<HTMLInputElement>(null)
  const [supplyLoading, setSupplyLoading] = useState(false)
  const supplyLock = useRef(false)
  const [pendingCheckout, setPendingCheckout] = useState<PendingCheckout | null>(null)
  const pendingCheckoutRef = useRef<PendingCheckout | null>(null)
  const [checkoutLoading, setCheckoutLoading] = useState(false)
  const checkoutLock = useRef(false)
  const [recentSales, setRecentSales] = useState<Sale[]>([])
  const [recentLoading, setRecentLoading] = useState(false)
  const [recentError, setRecentError] = useState('')
  const [recentQuery, setRecentQuery] = useState('')
  const [salesPreset, setSalesPreset] = useState<SalesPreset>('today')
  const [customFrom, setCustomFrom] = useState('')
  const [customTo, setCustomTo] = useState('')
  const [periodSummary, setPeriodSummary] = useState<SalesPage['summary']>({ saleCount: 0, totalMinor: 0, unitsSold: 0 })
  const [periodLoading, setPeriodLoading] = useState(false)
  const [periodError, setPeriodError] = useState('')
  const [unitsPreset, setUnitsPreset] = useState<UnitsReportPreset>('today')
const [unitsFrom, setUnitsFrom] = useState('')
const [unitsTo, setUnitsTo] = useState('')
const [receiptPreset, setReceiptPreset] = useState<UnitsReportPreset>('today')
const [receiptFrom, setReceiptFrom] = useState('')
const [receiptTo, setReceiptTo] = useState('')
const receiptRange = useMemo(
  () => salesRange(receiptPreset, receiptFrom, receiptTo),
  [receiptPreset, receiptFrom, receiptTo],
)
const [unitsReport, setUnitsReport] = useState<UnitsReport>({
  items: [],
  totalUnits: 0,
  productCount: 0,
})
const [unitsLoading, setUnitsLoading] = useState(false)
const [unitsError, setUnitsError] = useState('')
const [unitsQuery, setUnitsQuery] = useState('')
  const [salesRefresh, setSalesRefresh] = useState(0)
  const [archiveSales, setArchiveSales] = useState<Sale[]>([])
  const [archiveSearch, setArchiveSearch] = useState('')
  const [archiveCursor, setArchiveCursor] = useState<string | null>(null)
  const [archiveHasMore, setArchiveHasMore] = useState(false)
  const [archiveLoading, setArchiveLoading] = useState(false)
  const [archiveError, setArchiveError] = useState('')
  const [lastSale, setLastSale] = useState<Sale | null>(null)
  const [printRequest, setPrintRequest] = useState<PrintRequest | null>(null)
  const [unitsPrintRequest, setUnitsPrintRequest] =
  useState<UnitsPrintRequest | null>(null)
  const [printError, setPrintError] = useState('')
  const [printStatus, setPrintStatus] = useState('')
  const [printing, setPrinting] = useState(false)
  const scanInputRef = useRef<HTMLInputElement>(null)
  const lastScanRef = useRef({ code: '', time: 0 })
  const printTokenRef = useRef(0)
  const printLock = useRef(false)
  const archiveRequestRef = useRef(0)

  useEffect(() => {
    let cancelled = false
    const refreshLocalSales = () => void Promise.all([readLocalCollection<Sale>('sales'), listQueuedOperations()]).then(([cachedSales, operations]) => {
      if (cancelled) return
      const queuedSales = operations.flatMap((operation) => {
        if (operation.type === 'sale.create' && operation.status !== 'synchronized' && isSale(operation.payload.localSale)) return [operation.payload.localSale]
        if (operation.type === 'pending-order.accept' && operation.status !== 'synchronized' && isSale(operation.payload.localSale)) return [operation.payload.localSale]
        return []
      })
      const localSales = [...queuedSales, ...cachedSales].filter((sale, index, all) => all.findIndex((item) => item.id === sale.id) === index)
      setRecentSales((current) => [...localSales, ...current.filter((sale) => !localSales.some((local) => local.id === sale.id))])
    }).catch(() => undefined)
    refreshLocalSales()
    window.addEventListener('electric-house-queue-changed', refreshLocalSales)
    return () => { cancelled = true; window.removeEventListener('electric-house-queue-changed', refreshLocalSales) }
  }, [])

  const updateCart = useCallback((update: (lines: CartLine[]) => CartLine[]) => {
    const next = update(cartRef.current)
    cartRef.current = next
    setCart(next)
  }, [])

  useEffect(() => {
    if (!products.length) return
    updateCart((lines) => lines.map((line) => ({ ...line, product: products.find((item) => item.id === line.product.id) ?? line.product })))
  }, [products, updateCart])

  const filteredProducts = useMemo(() => {
    const value = query.trim().toLowerCase()
    if (!value) return []
    return products.filter((product) =>
      `${product.name} ${product.sku} ${product.model} ${product.barcode ?? ''}`.toLowerCase().includes(value),
    ).slice(0, 8)
  }, [products, query])

 const subtotalMinor = cart.reduce((sum, line) => {
  return sum + Math.round(line.unitPriceMinor * line.quantity)
}, 0)
  const discountInput = discountValue.trim() === '' ? 0 : Number(discountValue)
  const discountValid = Number.isFinite(discountInput) && discountInput >= 0 && (discountType !== 'percentage' || discountInput <= 100) && (discountType !== 'fixed' || Math.round(discountInput * 100) <= subtotalMinor)
  const discountMinor = discountType === 'percentage' ? Math.round(subtotalMinor * (discountInput || 0) / 100) : Math.round((discountInput || 0) * 100)
  const totalMinor = Math.max(0, subtotalMinor - discountMinor)
  const cashMinor = cashTendered.trim() === '' ? 0 : Math.round((Number(cashTendered) || 0) * 100)
  const transferMinor = transferTendered.trim() === '' ? 0 : Math.round((Number(transferTendered) || 0) * 100)
  const receivedMinor = cashMinor + transferMinor || (cashSelected !== transferSelected ? totalMinor : 0)
  const itemCount = cart.reduce((sum, line) => sum + line.quantity, 0)
  const pending = pendingCheckout !== null
  const cartLocked = pending || checkoutLoading
  const selectedRange = useMemo(() => salesRange(salesPreset, customFrom, customTo), [salesPreset, customFrom, customTo])
  const unitsRange = useMemo(
  () => salesRange(unitsPreset, unitsFrom, unitsTo),
  [unitsPreset, unitsFrom, unitsTo],
)
const filteredUnits = useMemo(() => {
  const value = unitsQuery.trim().toLocaleLowerCase()

  return unitsReport.items
    .filter((item) =>
      !value || item.name.toLocaleLowerCase().includes(value)
    )
    .sort(
      (a, b) =>
        b.quantitySold - a.quantitySold ||
        a.name.localeCompare(b.name)
    )
}, [unitsReport.items, unitsQuery])
  const normalizedReceiptQuery = recentQuery.trim().toLocaleLowerCase()

const isReceiptInRange = (sale: Sale) => {
  if (!receiptRange) return false

  const saleTime = new Date(sale.createdAt).getTime()
  if (Number.isNaN(saleTime)) return false

  return (
    (!receiptRange.from || saleTime >= receiptRange.from.getTime()) &&
    (!receiptRange.to || saleTime < receiptRange.to.getTime())
  )
}

const matchingRecentSales = recentSales.filter(
  (sale) =>
    sale.receiptNumber.toLocaleLowerCase().includes(normalizedReceiptQuery) &&
    isReceiptInRange(sale),
)

const recentSaleIds = new Set(recentSales.map((sale) => sale.id))

const visibleArchiveSales =
  archiveSearch === recentQuery
    ? archiveSales.filter(
        (sale) =>
          !recentSaleIds.has(sale.id) &&
          isReceiptInRange(sale),
      )
    : []

const visibleReceipts = [...matchingRecentSales, ...visibleArchiveSales]

  useEffect(() => {
    if (!active) return
    if (!selectedRange) { setPeriodLoading(false); setPeriodError('Enter a valid custom date range.'); setPeriodSummary({ saleCount: 0, totalMinor: 0, unitsSold: 0 }); return }
    const params = new URLSearchParams({ paged: '1', limit: '10' })
    if (selectedRange.from) params.set('from', selectedRange.from.toISOString())
    if (selectedRange.to) params.set('to', selectedRange.to.toISOString())
    let cancelled = false
    setPeriodLoading(true); setPeriodError('')
    fetch(`/api/sales?${params.toString()}`, { cache: 'no-store' })
      .then(async (response) => {
        const result: unknown = await response.json().catch(() => null)
        if (!response.ok || !isSalesPage(result)) throw new Error(typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string' ? result.message : 'Sales summary is unavailable')
        if (!cancelled) setPeriodSummary(result.summary)
      })
      .catch((error: unknown) => { if (!cancelled) setPeriodError(error instanceof Error ? error.message : 'Sales summary is unavailable') })
      .finally(() => { if (!cancelled) setPeriodLoading(false) })
    return () => { cancelled = true }
  }, [active, selectedRange, salesRefresh])
  useEffect(() => {
  if (!active) return

  if (!unitsRange || !unitsRange.from || !unitsRange.to) {
    setUnitsLoading(false)
    setUnitsError(
      unitsPreset === 'custom'
        ? 'Select both a start date and an end date.'
        : 'Select a valid date range.',
    )
    setUnitsReport({ items: [], totalUnits: 0, productCount: 0 })
    return
  }

  const params = new URLSearchParams({
    from: unitsRange.from.toISOString(),
    to: unitsRange.to.toISOString(),
  })

  let cancelled = false

  setUnitsLoading(true)
  setUnitsError('')

  fetch(`/api/sales/units?${params.toString()}`, { cache: 'no-store' })
    .then(async (response) => {
      const result: unknown = await response.json().catch(() => null)

      if (!response.ok || !isUnitsReport(result)) {
        throw new Error(
          typeof result === 'object' && result !== null &&
          'message' in result && typeof result.message === 'string'
            ? result.message
            : 'Units sold report is unavailable',
        )
      }

      if (!cancelled) setUnitsReport(result)
    })
    .catch((error: unknown) => {
      if (!cancelled) {
        setUnitsError(
          error instanceof Error ? error.message : 'Units sold report is unavailable',
        )
        setUnitsReport({ items: [], totalUnits: 0, productCount: 0 })
      }
    })
    .finally(() => {
      if (!cancelled) setUnitsLoading(false)
    })

  return () => {
    cancelled = true
  }
}, [active, unitsRange, unitsPreset, salesRefresh])

  const loadArchivePage = useCallback(async (cursor: string | null) => {
    const requestId = ++archiveRequestRef.current
    setArchiveLoading(true); setArchiveError('')
    const params = new URLSearchParams({ paged: '1', limit: '50' })

if (recentQuery.trim()) params.set('q', recentQuery.trim())

if (!receiptRange) {
  setArchiveLoading(false)
  setArchiveError('Enter a valid receipt date range.')
  return
}

if (receiptRange.from) {
  params.set('from', receiptRange.from.toISOString())
}

if (receiptRange.to) {
  params.set('to', receiptRange.to.toISOString())
}

if (cursor) params.set('cursor', cursor)
    try {
      const response = await fetch(`/api/sales?${params.toString()}`, { cache: 'no-store' })
      const result: unknown = await response.json().catch(() => null)
      if (!response.ok || !isSalesPage(result)) throw new Error(typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string' ? result.message : 'Receipt history is unavailable')
      if (requestId === archiveRequestRef.current) {
        setArchiveSales((current) => cursor ? [...current, ...result.sales.filter((sale) => !current.some((item) => item.id === sale.id))] : result.sales)
        setArchiveSearch(recentQuery)
        setArchiveCursor(result.nextCursor)
        setArchiveHasMore(result.hasMore)
      }
    } catch (error) {
      if (requestId === archiveRequestRef.current) setArchiveError(error instanceof Error ? error.message : 'Receipt history is unavailable')
    } finally {
      if (requestId === archiveRequestRef.current) setArchiveLoading(false)
    }
  }, [recentQuery, receiptRange])

  useEffect(() => {
    if (!active) return
    setArchiveSales([])
    setArchiveSearch(recentQuery)
    setArchiveCursor(null)
    setArchiveHasMore(false)
    const timer = window.setTimeout(() => { void loadArchivePage(null) }, 250)
    return () => window.clearTimeout(timer)
 }, [active, recentQuery, receiptPreset, receiptFrom, receiptTo, salesRefresh, loadArchivePage])

  useEffect(() => {
    if (!active) return
    let cancelled = false
    setRecentLoading(true)
    setRecentError('')
    fetch('/api/sales?limit=10&paged=1', { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Saved sales history is unavailable')
        const result: unknown = await response.json()
        if (!isSalesPage(result)) throw new Error('Saved sales history returned invalid data')
        if (!cancelled) {
          await Promise.all(result.sales.map((sale) => writeLocalRecord('sales', sale.id, sale, false)))
          const [queued, cachedSales] = await Promise.all([listQueuedOperations().catch(() => []), readLocalCollection<Sale>('sales').catch(() => [])])
          const queuedSales = queued.filter((operation) => operation.type === 'sale.create' && operation.status !== 'synchronized').map((operation) => operation.payload.localSale).filter(isSale)
          const localSales = [...queuedSales, ...cachedSales].filter((sale, index, all) => all.findIndex((item) => item.id === sale.id) === index)
          setRecentSales([...localSales, ...result.sales.filter((sale) => !localSales.some((item) => item.id === sale.id))].slice(0, 20))
        }
      })
      .catch((error: unknown) => {
        console.error('Failed to load saved sales:', error)
        if (!cancelled) setRecentError(error instanceof Error ? error.message : 'Saved sales history is unavailable')
      })
      .finally(() => { if (!cancelled) setRecentLoading(false) })
    return () => { cancelled = true }
  }, [active, salesRefresh])

  useEffect(() => {
    if (!active || productsLoading || productsError || cartLocked) return
    const frame = window.requestAnimationFrame(() => scanInputRef.current?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [active, productsLoading, productsError, cartLocked])

  useEffect(() => {
    if (!printRequest) return
    const afterPrint = () => setPrintRequest(null)
    window.addEventListener('afterprint', afterPrint, { once: true })
    const frame = window.requestAnimationFrame(() => {
      try {
        window.print()
      } catch (error) {
        console.error('Browser print dialog failed:', error)
        setPrintError('The print dialog could not be opened. Try again from this saved sale.')
        setPrintRequest(null)
      }
    })
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('afterprint', afterPrint)
    }
  }, [printRequest])

    useEffect(() => {
    if (!unitsPrintRequest) return

    const afterPrint = () => setUnitsPrintRequest(null)

    window.addEventListener('afterprint', afterPrint, { once: true })

    const frame = window.requestAnimationFrame(() => {
      try {
        window.print()
      } catch (error) {
        console.error('Units report print failed:', error)
        setUnitsPrintRequest(null)
      }
    })

    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('afterprint', afterPrint)
    }
  }, [unitsPrintRequest])

  const setPending = (value: PendingCheckout | null) => {
    pendingCheckoutRef.current = value
    setPendingCheckout(value)
  }

  const addProduct = (product: Product) => {
    if (cartLocked) return

    const current = cartRef.current.find(
      (line) => line.product.id === product.id
    )
    const nextQuantity = (current?.quantity ?? 0) + 1

    if (!Number.isFinite(product.price) || product.price < 0) {
      setMessage(`${product.name} has an invalid selling price.`)
      return
    }

    if (
      typeof product.status === 'string' &&
      product.status.trim().toLowerCase() === 'discontinued'
    ) {
      setMessage(`${product.name} is discontinued and cannot be sold.`)
      return
    }

    const available = availableStock(product)

    if (!Number.isFinite(available) || available <= 0) {
      setMessage(`${product.name} is out of stock.`)
      return
    }

    if (nextQuantity > available) {
      setMessage(`Insufficient stock for ${product.name}. Available: ${available}.`)
      return
    }

    updateCart((lines) =>
      current
        ? lines.map((line) =>
            line.product.id === product.id
              ? { ...line, quantity: line.quantity + 1 }
              : line
          )
        : [
            ...lines,
            {
              product,
              quantity: 1,
              unitPriceMinor: Math.round(product.price * 100),
            },
          ]
    )

    setMessage(
      current
        ? `${product.name} quantity increased.`
        : `${product.name} added to cart.`
    )
  }

  const changeQuantity = (id: number, rawValue: string) => {
    setQuantityDrafts((drafts) => ({ ...drafts, [id]: rawValue }))
    const quantity = Number(rawValue)
    const line = cartRef.current.find((item) => item.product.id === id)
    if (rawValue && line && Number.isFinite(quantity) && quantity > 0 && quantity <= availableStock(line.product) &&
      Math.abs(quantity * 1000 - Math.round(quantity * 1000)) <= 0.000001) {
      updateCart((lines) => lines.map((item) => item.product.id === id ? { ...item, quantity } : item))
      setMessage('')
    }
  }

  const processBarcode = () => {
    if (cartLocked) return
    const code = normalizeCode(barcode)
    if (!code) {
      setMessage('Enter or scan a barcode before adding a product.')
      return
    }
    if (code.length > 128 || /[\u0000-\u001f\u007f]/.test(code)) {
      setBarcode('')
      setMessage('Invalid barcode. Scan or enter a valid product code.')
      return
    }
    if (productsLoading) {
      setMessage('Inventory is still loading. Wait before scanning.')
      return
    }
    if (productsError) {
      setMessage(productsError)
      return
    }

    const scanTime = Date.now()
    if (lastScanRef.current.code === code && scanTime - lastScanRef.current.time < 100) {
      setBarcode('')
      return
    }
    lastScanRef.current = { code, time: scanTime }

    const exactBarcodeMatches = products.filter((product) =>
      typeof product.barcode === 'string' && normalizeCode(product.barcode) === code,
    )
    let product: Product | undefined
    if (exactBarcodeMatches.length > 1) {
      setBarcode('')
      setMessage(`Barcode ${code} is assigned to more than one product. Resolve the duplicate in Stocks.`)
      window.setTimeout(() => scanInputRef.current?.focus(), 0)
      return
    }
    if (exactBarcodeMatches.length === 1) {
      product = exactBarcodeMatches[0]
    } else {
      const codeMatches = products.filter((item) =>
        [item.sku, item.model].some((value) => typeof value === 'string' && value.trim().toLowerCase() === code.toLowerCase()),
      )
      if (codeMatches.length > 1) {
        setBarcode('')
        setMessage(`Product code ${code} is ambiguous. Search inventory and select the product manually.`)
        window.setTimeout(() => scanInputRef.current?.focus(), 0)
        return
      }
      product = codeMatches[0]
    }

    setBarcode('')
    if (product) addProduct(product)
    else setMessage(`Product not found for barcode ${code}. Add it to inventory before selling.`)
    window.setTimeout(() => scanInputRef.current?.focus(), 0)
  }

  const commitQuantity = (id: number) => {
    const rawValue = quantityDrafts[id]
    if (rawValue === undefined) return
    const quantity = Number(rawValue)
    const line = cartRef.current.find((item) => item.product.id === id)
    if (!Number.isFinite(quantity) || quantity <= 0 || Math.abs(quantity * 1000 - Math.round(quantity * 1000)) > 0.000001) {
      setMessage('Quantity must be positive and can have at most three decimal places.')
      setQuantityDrafts((drafts) => { const next = { ...drafts }; delete next[id]; return next })
      return
    }
    if (!line || quantity > availableStock(line.product)) {
      setMessage(`Insufficient stock for ${line?.product.name ?? 'this product'}. Available: ${line ? availableStock(line.product) : 0}.`)
      setQuantityDrafts((drafts) => { const next = { ...drafts }; delete next[id]; return next })
      return
    }
    updateCart((lines) => lines.map((item) => item.product.id === id ? { ...item, quantity } : item))
    setQuantityDrafts((drafts) => { const next = { ...drafts }; delete next[id]; return next })
    setMessage('')
  }
  const commitUnitPrice = (id: number) => {
  const rawValue = unitPriceDrafts[id]
  if (rawValue === undefined) return

  const price = Number(rawValue)
  const unitPriceMinor = Math.round(price * 100)

  if (
    !rawValue.trim() ||
    !Number.isFinite(price) ||
    price < 0 ||
    !Number.isSafeInteger(unitPriceMinor) ||
    Math.abs(price * 100 - unitPriceMinor) > 0.000001
  ) {
    setMessage('Unit price must be a valid amount with at most two decimal places.')
    setUnitPriceDrafts((drafts) => {
      const next = { ...drafts }
      delete next[id]
      return next
    })
    return
  }

  updateCart((lines) =>
    lines.map((line) =>
      line.product.id === id ? { ...line, unitPriceMinor } : line
    )
  )

  setUnitPriceDrafts((drafts) => {
    const next = { ...drafts }
    delete next[id]
    return next
  })

  setMessage('')
}

  const markSaleCompleted = async (sale: Sale, locallyQueued = false) => {
    await writeLocalRecord('sales', sale.id, sale, locallyQueued).catch((error) => console.warn('Could not cache completed sale history:', error))
    updateCart(() => [])
    setQuantityDrafts({})
    setUnitPriceDrafts({})
    setCashTendered('')
    setTransferTendered(''); setCashSelected(false); setTransferSelected(false); setDiscountValue(''); setDiscountType('percentage')
    setPending(null)
    setLastSale(sale)
    setRecentSales((sales) => [sale, ...sales.filter((item) => item.id !== sale.id)].slice(0, 10))
    setSalesRefresh((value) => value + 1)
    setMessage(locallyQueued ? `Sale ${sale.receiptNumber} saved on this device. It is pending synchronization.` : `Sale ${sale.receiptNumber} saved.`)
    if (!locallyQueued) void printSale(sale)
    if (locallyQueued) return
    try {
      await onRefreshProducts()
    } catch (error) {
      console.error('Sale was saved but inventory refresh failed:', error)
      setMessage(`Sale ${sale.receiptNumber} completed. Inventory could not refresh; reload the dashboard. The saved receipt remains available.`)
    }
  }

  const fetchSale = async (id: string): Promise<Sale | null> => {
    const response = await fetch(`/api/sales/${encodeURIComponent(id)}`)
    if (response.status === 404) return null
    if (!response.ok) throw new Error('Could not verify the saved sale')
    const result: unknown = await response.json()
    if (!isSale(result)) throw new Error('Saved sale returned invalid data')
    return result
  }

  const submitCheckout = async () => {
    if (checkoutLock.current || checkoutLoading) return
    checkoutLock.current = true
    const savedPending = pendingCheckoutRef.current
    let request = savedPending

    if (!request) {
      const hasInvalidDraft = Object.values(quantityDrafts).some((value) => {
        const quantity = Number(value)
        return !value || !Number.isFinite(quantity) || quantity <= 0 || Math.abs(quantity * 1000 - Math.round(quantity * 1000)) > 0.000001
      })
      if (hasInvalidDraft) {
        setMessage('Fix the invalid quantity before checkout.')
        checkoutLock.current = false
        return
      }
      if (!cartRef.current.length) {
        setMessage('Add a product before checkout.')
        checkoutLock.current = false
        return
      }
      const enteredCashAmount = cashTendered.trim() === '' ? 0 : Number(cashTendered)
      const enteredTransferAmount = transferTendered.trim() === '' ? 0 : Number(transferTendered)
      if (!cashSelected && !transferSelected) {
        setMessage('Select Cash, Transfer, or both payment methods.')
        setPaymentSelectionError(true)
        paymentMethodsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        paymentMethodsRef.current?.focus()
        checkoutLock.current = false
        return
      }
      setPaymentSelectionError(false)
      if (!discountValid) {
        setMessage('Enter a valid discount that does not exceed the subtotal.')
        checkoutLock.current = false
        return
      }
      const singleMethod = cashSelected !== transferSelected
      if ([enteredCashAmount, enteredTransferAmount].some((amount) => !Number.isFinite(amount) || amount < 0 || Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001) ||
        (!cashSelected && enteredCashAmount !== 0) || (!transferSelected && enteredTransferAmount !== 0) ||
        (!singleMethod && ((cashSelected && enteredCashAmount <= 0) || (transferSelected && enteredTransferAmount <= 0)))) {
        setMessage('Enter valid received amounts for the selected payment methods.')
        checkoutLock.current = false
        return
      }
      const cashAmount = singleMethod && cashSelected && enteredCashAmount === 0 ? totalMinor / 100 : enteredCashAmount
      const transferAmount = singleMethod && transferSelected && enteredTransferAmount === 0 ? totalMinor / 100 : enteredTransferAmount
      const totalReceived = cashAmount + transferAmount
      if (Math.round(totalReceived * 100) < totalMinor) {
        setMessage('The total received is less than the amount due.')
        checkoutLock.current = false
        return
      }
      request = {
        idempotencyKey: crypto.randomUUID(),
        items: cartRef.current.map(({ product, quantity, unitPriceMinor }) => ({
        productId: product.id,
        quantity,
        unitPriceMinor,
     })),
        cashTendered: totalReceived,
        cashReceived: cashAmount,
        transferReceived: transferAmount,
        cashSelected,
        transferSelected,
        discountType,
        discountValue: discountInput,
        customerName: customerName.trim(),
        customerPhone: customerPhone.trim(),
      }
      setPending(request)
    }

    setCheckoutLoading(true)
    setMessage('Checkout processing…')
    setPrintError('')
    const saveOfflineCheckout = async () => {
const localLines = request.items.map((item) => {
  const line = cartRef.current.find(
    (cartLine) => cartLine.product.id === item.productId
  )

  if (!line) {
    throw new Error('A checkout product is missing. Please reload the cart before retrying.')
  }

  return {
    productId: item.productId,
    name: line.product.name,
    sku: line.product.sku,
    barcode: line.product.barcode ?? '',
    quantity: item.quantity,
    unitPriceMinor: item.unitPriceMinor,
    lineTotalMinor: Math.round(item.unitPriceMinor * item.quantity),
  }
})
      const localSubtotalMinor = localLines.reduce((sum, line) => sum + line.lineTotalMinor, 0)
      const localDiscountMinor = request.discountType === 'percentage' ? Math.round(localSubtotalMinor * request.discountValue / 100) : Math.round(request.discountValue * 100)
      const localTotalMinor = localSubtotalMinor - localDiscountMinor
      if (!Number.isSafeInteger(localTotalMinor) || localTotalMinor < 0 || localLines.some((line) => !Number.isSafeInteger(line.unitPriceMinor) || line.unitPriceMinor < 0 || !Number.isSafeInteger(line.lineTotalMinor) || line.lineTotalMinor < 0)) throw new Error('The cart total is outside the supported payment range.')
      const localCashMinor = Math.round(request.cashReceived * 100), localTransferMinor = Math.round(request.transferReceived * 100)
      const localReceivedMinor = localCashMinor + localTransferMinor
      if (localReceivedMinor < localTotalMinor) throw new Error('Total received is less than the amount due.')
      const paymentMethod = request.cashSelected && request.transferSelected ? 'cash+transfer' : request.transferSelected ? 'transfer' : 'cash'
      const localChangeMinor = Math.max(0, localCashMinor - Math.max(0, localTotalMinor - localTransferMinor))
      const localSale: Sale = { id: request.idempotencyKey, receiptNumber: `LOCAL-${request.idempotencyKey.slice(0, 8).toUpperCase()}`, businessName: workspace, currency, createdAt: new Date().toISOString(), items: localLines, subtotalMinor: localSubtotalMinor, discountMinor: localDiscountMinor, discountType: request.discountType, discountValue: request.discountValue, taxMinor: 0, totalMinor: localTotalMinor, customerName: request.customerName, customerPhone: request.customerPhone, payment: { method: paymentMethod, status: 'paid', amountTenderedMinor: localReceivedMinor, cashReceivedMinor: localCashMinor, transferReceivedMinor: localTransferMinor, changeMinor: localChangeMinor } }
      const queuedOperations = await listQueuedOperations()
      const productDependencies = queuedOperations.filter((operation) => {
        if (operation.status === 'synchronized') return false
        const referencedIds = new Set<number>()
        if (operation.type.startsWith('product.') && typeof operation.recordId === 'number') referencedIds.add(operation.recordId)
        if (typeof operation.payload.productId === 'number') referencedIds.add(operation.payload.productId)
        for (const key of ['items', 'lines']) {
          const rows = operation.payload[key]
          if (Array.isArray(rows)) for (const row of rows) if (row && typeof row === 'object' && 'productId' in row && typeof row.productId === 'number') referencedIds.add(row.productId)
        }
        return localLines.some((line) => referencedIds.has(line.productId)) && /^(product\.|store\.receipt\.|transfer\.|pending-order\.|sale\.)/.test(operation.type)
      }).map((operation) => operation.id)
      const stockUpdates = await saveOfflineSaleAndOperation(localSale, {
        id: request.idempotencyKey, type: 'sale.create', label: `POS sale ${localSale.receiptNumber}`, target: '/api/sales', method: 'POST', payload: { ...request, localSale, lowStockThreshold },
        ...(productDependencies.length ? { dependsOn: productDependencies } : {}),
      }, localLines.map((line) => ({ productId: line.productId, quantity: line.quantity, unitPriceMinor: line.unitPriceMinor })), lowStockThreshold)
      onLocalSale(stockUpdates as unknown as Product[])
      window.dispatchEvent(new Event('electric-house-queue-changed'))
      await markSaleCompleted(localSale, true)
    }
    try {
      const queuedOperations = await listQueuedOperations()
      const dependsOnPendingInventory = queuedOperations.some((operation) => {
        if (operation.status === 'synchronized' || !/^(product\.|store\.receipt\.|transfer\.|pending-order\.|sale\.)/.test(operation.type)) return false
        const affected = new Set<number>()
        if (typeof operation.recordId === 'number' && operation.type.startsWith('product.')) affected.add(operation.recordId)
        if (typeof operation.payload.productId === 'number') affected.add(operation.payload.productId)
        for (const key of ['items', 'lines']) {
          const rows = operation.payload[key]
          if (Array.isArray(rows)) for (const row of rows) if (row && typeof row === 'object' && 'productId' in row && typeof row.productId === 'number') affected.add(row.productId)
        }
        return request!.items.some((line) => affected.has(line.productId))
      })
      if (dependsOnPendingInventory) {
        await saveOfflineCheckout()
        return
      }
      if (!shouldAttemptServerRequest()) {
        await saveOfflineCheckout()
        return
      }
      let response: Response
      try {
        response = await fetch('/api/sales', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        })
      } catch (networkError) {
        if (!(networkError instanceof TypeError)) throw networkError
        try {
          const persistedSale = await fetchSale(request.idempotencyKey)
          if (persistedSale) { await markSaleCompleted(persistedSale); return }
        } catch (verificationError) { console.error('Could not reconcile checkout after a network error:', verificationError) }
        await saveOfflineCheckout()
        return
      }
      const queueableServerFailure = !response.ok && await shouldQueueAfterServerFailure(response)
      const result: unknown = await response.json().catch(() => null)
      if (response.ok && isSale(result)) {
        await markSaleCompleted(result)
        return
      }

      const serverMessage = typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string'
        ? result.message
        : 'Checkout was rejected. Review the cart and try again.'

      if (response.status >= 500 || response.ok) {
        try {
          const persistedSale = await fetchSale(request.idempotencyKey)
          if (persistedSale) {
            await markSaleCompleted(persistedSale)
            return
          }
        } catch (verificationError) {
          console.error('Could not reconcile checkout response:', verificationError)
        }
        if (response.ok || queueableServerFailure) {
          await saveOfflineCheckout()
          return
        }
        setMessage('Checkout could not be confirmed. Retry checkout to safely verify or complete the same sale.')
        return
      }

      setPending(null)
      setMessage(serverMessage)
      if (response.status === 409) {
        try {
          const currentProducts = await onRefreshProducts()
          const byId = new Map(currentProducts.map((product) => [product.id, product]))
          updateCart((lines) => lines.map((line) => ({ ...line, product: byId.get(line.product.id) ?? line.product })))
        } catch (refreshError) {
          console.error('Failed to refresh inventory after a rejected checkout:', refreshError)
          setMessage(`${serverMessage} Inventory could not be refreshed; reload the dashboard before retrying.`)
        }
      }
    } catch (error) {
      console.error('Checkout request failed:', error)
      setMessage(error instanceof Error ? error.message : 'Checkout failed. Retry the same checkout before changing the cart.')
    } finally {
      setCheckoutLoading(false)
      checkoutLock.current = false
    }
  }

  const submitSupply = async () => {
    if (supplyLock.current || checkoutLock.current || !cartRef.current.length) return
    if (!customerName.trim()) {
      setMessage('Fill in the customer name before supplying this order.')
      customerNameInput.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      customerNameInput.current?.focus({ preventScroll: true })
      return
    }
    if (!customerPhone.trim()) {
      setMessage('Fill in the customer phone number before supplying this order.')
      customerPhoneInput.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      customerPhoneInput.current?.focus({ preventScroll: true })
      return
    }
    const expectedAmount = Number(supplyAmount)
    const amountMinor = Math.round(expectedAmount * 100)
    if (!Number.isFinite(expectedAmount) || !Number.isSafeInteger(amountMinor) || amountMinor <= 0 || Math.abs(expectedAmount * 100 - amountMinor) > 0.000001) {
      setMessage('Enter an amount greater than zero with no more than two decimal places.')
      return
    }
    const quantitiesValid = !Object.values(quantityDrafts).some((value) => {
      const quantity = Number(value)
      return !value || !Number.isFinite(quantity) || quantity <= 0 || Math.abs(quantity * 1000 - Math.round(quantity * 1000)) > 0.000001
    })
    if (!quantitiesValid) { setMessage('Fix the invalid quantity before submitting this order.'); return }
   const lines = cartRef.current.map(
  ({ product, quantity, unitPriceMinor }) => ({
    product,
    quantity,
    unitPriceMinor,
  })
)

for (const line of lines) {
  const available = availableStock(line.product)

  if (line.quantity > available) {
    setMessage(
      `Insufficient available stock for ${line.product.name}. Available: ${available}.`
    )
    return
  }

  if (
    !Number.isSafeInteger(line.unitPriceMinor) ||
    line.unitPriceMinor < 0
  ) {
    setMessage(`${line.product.name} has an invalid cart unit price.`)
    return
  }
}

const items = lines.map(({ product, quantity, unitPriceMinor }) => ({
  productId: product.id,
  quantity,
  unitPriceMinor,
}))

const id = crypto.randomUUID()
const createdAt = new Date().toISOString()
const reference = `PO-${createdAt.slice(0, 10).replaceAll('-', '')}-${id.slice(0, 8).toUpperCase()}`

const orderItems = lines.map(
  ({ product, quantity, unitPriceMinor }) => {
    const lineTotalMinor = Math.round(unitPriceMinor * quantity)

    return {
      productId: product.id,
      name: product.name,
      sku: product.sku || product.model,
      barcode: product.barcode ?? '',
      quantity,
      unitPriceMinor,
      lineTotalMinor,
    }
  }
)

const totalMinor = orderItems.reduce(
  (sum, line) => sum + line.lineTotalMinor,
  0
)

if (
  !Number.isSafeInteger(totalMinor) ||
  totalMinor <= 0 ||
  orderItems.some(
    (line) =>
      !Number.isSafeInteger(line.unitPriceMinor) ||
      !Number.isSafeInteger(line.lineTotalMinor)
  )
) {
  setMessage('Order total is outside the supported amount.')
  return
}

if (amountMinor > totalMinor) {
  setMessage('Initial payment cannot exceed the total procurement amount.')
  return
}

const initialPayment = {
  id,
  amountMinor,
  createdAt,
  createdByUserId: user?.userId ?? 'env-admin',
  createdByEmail: user?.email ?? 'Current user',
  createdByRole: user?.role ?? 'admin',
  syncStatus: 'Pending Sync' as const,
}

const localOrder: PendingOrder = {
  id,
  reference,
  status: 'Pending',
  customerName: customerName.trim(),
  customerPhone: customerPhone.trim(),
  amountMinor: totalMinor,
  totalPaidMinor: amountMinor,
  outstandingMinor: totalMinor - amountMinor,
  paymentStatus: amountMinor === totalMinor ? 'Paid' : 'Partially paid',
  payments: [initialPayment],
  createdAt,
  items: orderItems,
  subtotalMinor: totalMinor,
  totalMinor,
  history: [
    {
      at: createdAt,
      actor: user?.email ?? 'You (this device)',
      event: 'Procurement request submitted',
    },
  ],
  localPending: true,
}

const payload = {
  operationId: id,
  customerName: localOrder.customerName,
  customerPhone: localOrder.customerPhone,
  initialPaymentMinor: amountMinor,
  amountMinor,
  items,
}
    supplyLock.current = true; setSupplyLoading(true); setMessage('Saving procurement request…')
    const saveLocally = async () => {
      const queued = await listQueuedOperations()
      const dependencies = queued.filter((item) => {
        if (item.status === 'synchronized' || !/^(product\.|store\.receipt\.|transfer\.|pending-order\.|sale\.)/.test(item.type)) return false
        const affected = new Set<number>()
        if (item.type.startsWith('product.') && typeof item.recordId === 'number') affected.add(item.recordId)
        if (typeof item.payload.productId === 'number') affected.add(item.payload.productId)
        for (const key of ['items', 'lines']) {
          const rows = item.payload[key]
          if (Array.isArray(rows)) for (const row of rows) if (row && typeof row === 'object' && 'productId' in row && typeof row.productId === 'number') affected.add(row.productId)
        }
        return orderItems.some((line) => affected.has(line.productId))
      }).map((item) => item.id)
      const stockUpdates = await savePendingOrderAndOperation(localOrder, { id, type: 'pending-order.create', label: `Procure ${reference}`, target: '/api/pending-orders', method: 'POST', payload, ...(dependencies.length ? { dependsOn: dependencies } : {}), recordCollection: 'pendingOrders', recordId: id }, 'reserve', lowStockThreshold)
      onLocalSale(stockUpdates as Product[])
      return localOrder
    }
    try {
      let saved = localOrder
      let queued = false
      const earlierInventoryOps = await listQueuedOperations()
      const hasEarlierInventory = earlierInventoryOps.some((item) => item.status !== 'synchronized' && /^(product\.|store\.receipt\.|transfer\.|pending-order\.|sale\.)/.test(item.type) && (() => {
        const ids = new Set<number>()
        if (item.type.startsWith('product.') && typeof item.recordId === 'number') ids.add(item.recordId)
        if (typeof item.payload.productId === 'number') ids.add(item.payload.productId)
        for (const key of ['items', 'lines']) { const rows = item.payload[key]; if (Array.isArray(rows)) for (const row of rows) if (row && typeof row === 'object' && 'productId' in row && typeof row.productId === 'number') ids.add(row.productId) }
        return items.some((line) => ids.has(line.productId))
      })())
      if (!hasEarlierInventory && shouldAttemptServerRequest()) {
        let response: Response | null = null
        try { response = await fetch('/api/pending-orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }) }
        catch (error) { if (!(error instanceof TypeError)) throw error }
        const result = response ? await response.json().catch(() => null) : null
        if (response?.ok && result?.order) {
          saved = result.order as PendingOrder
          try {
            await writeLocalRecord('pendingOrders', id, saved, false)
            if (Array.isArray(result.inventory)) {
              for (const product of result.inventory) if (product && typeof product.id === 'number') await writeLocalRecord('products', product.id, product, false)
              onLocalSale(result.inventory as Product[])
            }
          } catch (cacheError) { console.warn('Procurement request was saved by the server, but its local cache could not be refreshed:', cacheError) }
        } else if (response) throw new Error(typeof result?.message === 'string' ? result.message : `Procurement request failed (${response.status})`)
        else { saved = await saveLocally(); queued = true }
      } else { saved = await saveLocally(); queued = true }
      onOrderCreated(saved)
      window.dispatchEvent(new Event('electric-house-queue-changed'))
      updateCart(() => []); setQuantityDrafts({}); setCashTendered(''); setCustomerName(''); setCustomerPhone(''); setSupplyAmount('')
      setMessage(queued ? `${reference} saved on this device and is waiting for Sync Now.` : `${reference} saved to Procurement.`)
    } catch (cause) {
      console.error('Could not save pending order:', cause)
      setMessage(cause instanceof Error ? cause.message : 'Procurement request could not be saved')
    } finally { supplyLock.current = false; setSupplyLoading(false) }
  }

  const openUnitsReportPrint = () => {
  if (!unitsRange?.from || !unitsRange?.to || unitsLoading || unitsError) {
    return
  }

  setUnitsPrintRequest({
    items: filteredUnits,
    totalUnits: filteredUnits.reduce(
      (sum, item) => sum + item.quantitySold,
      0,
    ),
    productCount: filteredUnits.length,
    from: unitsRange.from,
    to: unitsRange.to,
    workspace,
    currency,
    printedAt: new Date().toLocaleString(),
  })
}

  const openReceipt = (sale: Sale) => {
    setPrintError('')
    printTokenRef.current += 1
    setPrintRequest({ sale, token: printTokenRef.current })
  }

  const printSale = async (sale: Sale) => {
    if (printLock.current) return
    printLock.current = true
    setPrinting(true)
    setPrintError('')
    setPrintStatus(`Sale ${sale.receiptNumber} saved. Sending receipt to the Bluetooth printer…`)
    const requestId = crypto.randomUUID()
    let lastError: unknown
    try {
      const base = 'http://127.0.0.1:17891'
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          const grantResponse = await fetch(`${base}/authorize`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
            signal: AbortSignal.timeout(5000),
          })
          const grant = await grantResponse.json().catch(() => null)
          if (!grantResponse.ok || typeof grant?.authorization !== 'string') {
            throw new Error(typeof grant?.error === 'string' ? grant.error : 'Local printer authorization failed')
          }
          const response = await fetch(`${base}/print-receipt`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${grant.authorization}`, 'Idempotency-Key': requestId },
            body: JSON.stringify(sale), signal: AbortSignal.timeout(15000),
          })
          const result = await response.json().catch(() => null)
          if (!response.ok) throw new Error(typeof result?.error === 'string' ? result.error : 'Printer rejected the receipt')
          setPrintStatus(`Receipt ${sale.receiptNumber} sent to ${typeof result.printer === 'string' ? result.printer : 'the Bluetooth printer'}.`)
          return
        } catch (error) {
          lastError = error
          if (attempt < 3) {
            setPrintStatus(`Printer connection interrupted. Reconnecting and retrying (${attempt}/2)…`)
            await new Promise((resolve) => window.setTimeout(resolve, 1500))
          }
        }
      }
      throw lastError
    } catch (error) {
      console.error('Bluetooth receipt print failed:', error)
      setPrintStatus(`Sale ${sale.receiptNumber} is saved. The Bluetooth receipt was not confirmed.`)
      const reason = error instanceof TypeError
        ? 'Could not reach the local printer bridge. Start the MicroMec printer service and allow this site to access your local network in the browser if prompted.'
        : error instanceof Error ? error.message : 'Bluetooth printing failed.'
      setPrintError(`${reason} Retry the receipt or use the browser/PDF fallback.`)
    } finally {
      printLock.current = false
      setPrinting(false)
    }
  }

  useEffect(() => { onRegisterPrint(printSale) }, [onRegisterPrint, printSale])

  const roundedTenderMinor = receivedMinor
  const invalidQuantityDraft = Object.values(quantityDrafts).some((value) => {
    const quantity = Number(value)
    return !value || !Number.isFinite(quantity) || quantity <= 0 || Math.abs(quantity * 1000 - Math.round(quantity * 1000)) > 0.000001
  })
  const unavailableCartLine = cart.some(({ product, quantity }) => availableStock(product) < quantity || availableStock(product) <= 0 ||
    (typeof product.status === 'string' && product.status.trim().toLowerCase() === 'discontinued'))
  const checkoutDisabled = checkoutLoading || (!pending && (productsLoading || !!productsError || invalidQuantityDraft || unavailableCartLine || !cart.length))
  const supplyDisabled = supplyLoading || checkoutLoading || pending || productsLoading || !!productsError || invalidQuantityDraft || unavailableCartLine || cart.length === 0

  return <>
    <button type="button" className="pos-floating-button" onClick={onOpen} aria-label="Open point of sale cart">
      <ShoppingCart aria-hidden="true" />
      <span>Cart</span>
      {itemCount > 0 && <b className="pos-floating-count">{itemCount > 99 ? '99+' : itemCount}</b>}
    </button>

    {active && <section className="pos-page" aria-labelledby="pos-title">
      <div className="pos-header">
        <div>
          <div className="eyebrow">Sales workspace</div>
          <h2 id="pos-title">Point of Sale / Cart</h2>
          <p>Scan a product or search inventory to add it to this cart.</p>
        </div>
        <button className="secondary-button pos-clear" type="button" onClick={() => { updateCart(() => []); setQuantityDrafts({}); setMessage('Cart cleared.') }} disabled={!cart.length || cartLocked}>
          <Trash2 /> Clear cart
        </button>
      </div>

      {(user?.role === 'admin' || user?.role === 'manager') && <DailyMoneyAnalysis currency={currency} />}

      <div className="pos-layout">
        <div className="pos-left-column">
          <section className="panel pos-tools">
            <div className="pos-scanner-status"><span className={scannerReady ? 'pos-ready-dot is-ready' : 'pos-ready-dot'} />{productsLoading ? 'Loading inventory…' : productsError ? 'Inventory unavailable' : scannerReady ? 'Scanner ready — scan a barcode now' : 'Scanner paused while another field is active'}
              <button className="pos-focus-scanner" type="button" onClick={() => scanInputRef.current?.focus()} disabled={productsLoading || !!productsError || cartLocked}><Barcode /> Focus scanner</button>
            </div>
            <label className="pos-label" htmlFor="pos-barcode">USB barcode scanner input</label>
            <div className="pos-input-wrap pos-barcode-wrap">
              <Barcode aria-hidden="true" />
              <input ref={scanInputRef} id="pos-barcode" autoFocus={active && !productsLoading && !productsError && !cartLocked} autoComplete="off" value={barcode} disabled={cartLocked || productsLoading || !!productsError}
                onFocus={() => setScannerReady(true)} onBlur={() => setScannerReady(false)}
                onChange={(event) => setBarcode(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); processBarcode() } }}
                placeholder={productsLoading ? 'Loading inventory…' : 'Ready for scanner input…'} />
              <button className="primary-button" type="button" onClick={processBarcode} disabled={cartLocked || productsLoading || !!productsError}>Add</button>
            </div>
            <label className="pos-label pos-search-label" htmlFor="pos-search">Find a product</label>
            <div className="pos-input-wrap">
              <Search aria-hidden="true" />
              <input id="pos-search" autoComplete="off" value={query} disabled={cartLocked}
                onFocus={() => setScannerReady(false)} onChange={(event) => setQuery(event.target.value)} placeholder="Search by name, SKU, or barcode" />
              {query && <button className="pos-icon-action" type="button" onClick={() => setQuery('')} aria-label="Clear product search" disabled={cartLocked}><X /></button>}
            </div>
            {query && <div className="pos-search-results" role="listbox" aria-label="Matching inventory products">
              {filteredProducts.length ? filteredProducts.map((product) => <button type="button" role="option" aria-selected="false" key={product.id} onClick={() => { addProduct(product); setQuery('') }} disabled={cartLocked}>
                <span><b>{product.name}</b><small>{product.sku || product.model} · {availableStock(product)} available</small></span><strong>{money(product.price, currency)}</strong>
              </button>) : <p>No matching inventory item. Create it in Stocks before selling.</p>}
            </div>}
            {productsLoading && <p className="pos-message" role="status">Loading current inventory before enabling scans…</p>}
            {productsError && <p className="pos-error" role="alert">{productsError}</p>}
            {message && <p className="pos-message" role="status">{message}</p>}
          </section>

          {lastSale && <section className="pos-sale-complete" aria-label="Completed sale receipt">
            <div className="pos-sale-copy"><span className="pos-success-icon"><Check /></span><div><b>Sale saved</b><small>{lastSale.receiptNumber} · {formatSaleDate(lastSale.createdAt)}</small></div></div>
            <div className="pos-print-actions"><button type="button" className="primary-button" onClick={() => void printSale(lastSale)} disabled={printing}><Printer /> {printing ? 'Printing…' : 'Print receipt'}</button><button type="button" className="secondary-button" onClick={() => openReceipt(lastSale)}><FileDown /> Save / system print</button></div>
          </section>}
          {(printStatus || printError) && <div className={`pos-print-feedback${printError ? ' has-error' : ''}`} role={printError ? 'alert' : 'status'}><span className="pos-print-feedback-icon"><Printer /></span><div><b>{printError ? 'Printer needs attention' : 'Receipt status'}</b><span>{printError || printStatus}</span></div></div>}

          <section className="panel pos-cart-panel" aria-label="Cart items">
            <div className="pos-panel-heading"><div><h3>Cart items</h3><span>{itemCount} item{itemCount === 1 ? '' : 's'}</span></div></div>
            {cart.length === 0 ? <div className="pos-empty"><ShoppingCart /><b>Your cart is empty</b><span>Scan or search for an inventory product to get started.</span></div> : <>
              <div className="pos-table-wrap"><table className="pos-table">
                <thead><tr><th>Product</th><th>Unit price</th><th>Quantity</th><th>Line total</th><th aria-label="Actions"></th></tr></thead>
                <tbody>{cart.map(({ product, quantity, unitPriceMinor }) => <tr key={product.id}>
                  <td><b>{product.name}</b><small>{product.sku || product.model}{product.barcode ? ` · ${product.barcode}` : ''}</small></td>
                 <td>
  <div className="pos-unit-price">
    <span>{currency}</span>
    <input
      aria-label={`${product.name} unit price`}
      type="number"
      min="0"
      step="0.01"
      value={unitPriceDrafts[product.id] ?? (unitPriceMinor / 100).toFixed(2)}
      disabled={cartLocked}
      onChange={(event) =>
        setUnitPriceDrafts((drafts) => ({
          ...drafts,
          [product.id]: event.target.value,
        }))
      }
      onBlur={() => commitUnitPrice(product.id)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          event.currentTarget.blur()
        }
      }}
    />
  </div>
</td>
                  <td><div className="pos-quantity"><button type="button" aria-label={`Decrease ${product.name} quantity`} disabled={cartLocked} onClick={() => { setQuantityDrafts((drafts) => { const next = { ...drafts }; delete next[product.id]; return next }); quantity <= 1 ? updateCart((lines) => lines.filter((line) => line.product.id !== product.id)) : updateCart((lines) => lines.map((line) => line.product.id === product.id ? { ...line, quantity: line.quantity - 1 } : line)) }}><Minus /></button>
                    <input aria-label={`${product.name} quantity`} type="number" min="0.001" step="0.001" value={quantityDrafts[product.id] ?? quantity} disabled={cartLocked} onChange={(event) => changeQuantity(product.id, event.target.value)} onBlur={() => commitQuantity(product.id)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() } }} />
                    <button type="button" aria-label={`Increase ${product.name} quantity`} disabled={cartLocked || quantity + 1 > availableStock(product)} onClick={() => { setQuantityDrafts((drafts) => { const next = { ...drafts }; delete next[product.id]; return next }); updateCart((lines) => lines.map((line) => line.product.id === product.id ? { ...line, quantity: line.quantity + 1 } : line)) }}><Plus /></button></div></td>
                <td><b>{moneyMinor(Math.round(unitPriceMinor * quantity), currency)}</b></td>
                  <td><button className="pos-icon-action pos-remove" type="button" disabled={cartLocked} onClick={() => updateCart((lines) => lines.filter((line) => line.product.id !== product.id))} aria-label={`Remove ${product.name}`}><Trash2 /></button></td>
                </tr>)}</tbody>
              </table></div>
            </>}
          </section>
        </div>
        <aside className="pos-right-column">
          <section className="panel pos-side-summary">
            <div className="pos-panel-heading"><div><h3>Checkout</h3><span>Payment and discount</span></div></div>
            <div className="pos-side-total"><span>Subtotal</span><b>{moneyMinor(subtotalMinor, currency)}</b></div>
            <div className="pos-discount-block"><b>Discount</b><div className="pos-discount-controls"><select value={discountType} disabled={cartLocked} aria-label="Discount type" onChange={(event) => setDiscountType(event.target.value as 'percentage' | 'fixed')}><option value="percentage">Percentage</option><option value="fixed">Fixed amount</option></select><input aria-label="Discount value" type="number" min="0" max={discountType === 'percentage' ? 100 : undefined} step={discountType === 'percentage' ? '0.01' : '0.01'} value={discountValue} disabled={cartLocked} onChange={(event) => setDiscountValue(event.target.value)} placeholder={discountType === 'percentage' ? '0%' : '0.00'} /></div>{!discountValid && <small className="pos-error">Discount must be within the subtotal.</small>}</div>
            <div className="pos-side-total pos-discount-result"><span>Discount amount</span><b>−{moneyMinor(discountMinor, currency)}</b></div>
            <div className="pos-side-grand"><span>Final payable</span><strong>{moneyMinor(totalMinor, currency)}</strong></div>
            <div className="pos-customer-details">
              <div className="pos-customer-heading">
                <b>Customer details</b>
                <small>Optional for sales · Required for Procure</small>
              </div>
              <label>Customer name
                <input ref={customerNameInput} value={customerName} onChange={(event) => setCustomerName(event.target.value)} maxLength={160} disabled={cartLocked || supplyLoading} placeholder="Enter customer name" />
              </label>
              <label>Phone number
                <input ref={customerPhoneInput} value={customerPhone} onChange={(event) => setCustomerPhone(event.target.value)} maxLength={40} disabled={cartLocked || supplyLoading} placeholder="Enter phone number" />
              </label>
            </div>
            <div ref={paymentMethodsRef} className={`pos-payment-methods${paymentSelectionError ? ' needs-selection' : ''}`} tabIndex={-1} aria-label="Payment methods"><b>Payment methods</b><label><input type="checkbox" checked={cashSelected} disabled={cartLocked} onChange={(event) => { setCashSelected(event.target.checked); setPaymentSelectionError(false) }} /> Cash</label><label><input type="checkbox" checked={transferSelected} disabled={cartLocked} onChange={(event) => { setTransferSelected(event.target.checked); setPaymentSelectionError(false) }} /> Transfer</label>{paymentSelectionError && <small role="alert">Select at least one payment method.</small>}</div>
            <label className="pos-cash-label" htmlFor="pos-cash-tendered">Cash received</label>
            <div className="pos-cash-input"><span>{currency}</span><input id="pos-cash-tendered" type="number" min="0" step="0.01" value={cashTendered} disabled={cartLocked || !cashSelected} onChange={(event) => setCashTendered(event.target.value)} placeholder={cashSelected && !transferSelected ? (totalMinor / 100).toFixed(2) : '0.00'} /></div>
            <label className="pos-cash-label" htmlFor="pos-transfer-tendered">Transfer received</label>
            <div className="pos-cash-input"><span>{currency}</span><input id="pos-transfer-tendered" type="number" min="0" step="0.01" value={transferTendered} disabled={cartLocked || !transferSelected} onChange={(event) => setTransferTendered(event.target.value)} placeholder={transferSelected && !cashSelected ? (totalMinor / 100).toFixed(2) : '0.00'} /></div>
            <div className="pos-side-total"><span>Total received</span><b>{moneyMinor(receivedMinor, currency)}</b></div>
            {receivedMinor >= totalMinor ? <div className="pos-change-row"><span>Change</span><b>{moneyMinor(Math.max(0, roundedTenderMinor - totalMinor), currency)}</b></div> : <div className="pos-change-row"><span>Outstanding</span><b>{moneyMinor(Math.max(0, totalMinor - receivedMinor), currency)}</b></div>}
            <p>Receipts print automatically to the connected Bluetooth ESC/POS printer after checkout. You can reprint any saved receipt below.</p>
            <div className="pos-supply-customer"><label>Initial payment *<input type="number" min="0.01" step="0.01" value={supplyAmount} onChange={(event) => setSupplyAmount(event.target.value)} disabled={cartLocked || supplyLoading} placeholder="0.00" required /></label></div>
            <button type="button" className="primary-button pos-checkout-button" onClick={submitCheckout} disabled={checkoutDisabled}>
              {checkoutLoading ? 'Processing…' : pending ? 'Retry payment & print' : 'Payment & print'}
            </button>
            <button type="button" className="primary-button pos-checkout-button pos-supply-button" onClick={() => void submitSupply()} disabled={supplyDisabled}><Clock3 /> {supplyLoading ? 'Saving…' : 'Procure'}</button>
            {pending && !checkoutLoading && <small className="pos-pending-note">The previous request could not be confirmed. Retry it before changing the cart.</small>}
          </section>

          <section className="panel pos-todays-sales" aria-labelledby="todays-sales-title">
            <div className="pos-panel-heading"><div><h3 id="todays-sales-title">Today’s Sales</h3><span>Summary for the selected date range</span></div></div>
            <SalesRangeControls preset={salesPreset} setPreset={setSalesPreset} customFrom={customFrom} setCustomFrom={setCustomFrom} customTo={customTo} setCustomTo={setCustomTo} />
            <div className="pos-sales-metrics"><div><span>Completed sales</span><b>{periodSummary.saleCount.toLocaleString()}</b></div><div><span>Sales value</span><b>{moneyMinor(periodSummary.totalMinor, currency)}</b></div><div><span>Units sold</span><b>{periodSummary.unitsSold.toLocaleString(undefined, { maximumFractionDigits: 3 })}</b></div></div>
            {periodLoading && <p className="pos-history-footnote" role="status">Updating sales summary…</p>}
            {periodError && <p className="pos-error pos-history-footnote" role="alert">{periodError}</p>}
          </section>


          <section className="panel pos-units-report" aria-labelledby="units-report-title">
           
            <div className="pos-panel-heading pos-units-heading">
              <div>
                <h3 id="units-report-title">Units Sold Report</h3>
                <span>Product quantities sold during the selected period</span>
              </div>
              <button
                type="button"
                className="secondary-button"
                onClick={openUnitsReportPrint}
                disabled={
                  unitsLoading ||
                  !!unitsError ||
                  !unitsRange?.from ||
                  !unitsRange?.to ||
                  filteredUnits.length === 0 ||
                  !!unitsPrintRequest
                }
              >
                <Printer size={16} />
                Print report
              </button>
            </div>

            <UnitsReportRangeControls
              label="Units report"
              preset={unitsPreset}
              setPreset={setUnitsPreset}
              customFrom={unitsFrom}
              setCustomFrom={setUnitsFrom}
              customTo={unitsTo}
              setCustomTo={setUnitsTo}
            />

            <div className="pos-sales-metrics">
              <div>
                <span>Total units sold</span>
                <b>{unitsReport.totalUnits.toLocaleString(undefined, { maximumFractionDigits: 3 })}</b>
              </div>
              <div>
                <span>Products sold</span>
                <b>{unitsReport.productCount.toLocaleString()}</b>
              </div>
            </div>

            <label className="pos-recent-search pos-units-search mx-4">
              <Search size={14}  className=''/>
              <input
                value={unitsQuery}
                onChange={(event) => setUnitsQuery(event.target.value)}
                placeholder="Search product name"
                aria-label="Search units sold report by product name"
              />
            </label>

            {unitsLoading && (
              <p className="pos-history-footnote" role="status">
                Updating units sold report…
              </p>
            )}

            {unitsError && (
              <p className="pos-error pos-history-footnote" role="alert">
                {unitsError}
              </p>
            )}

            {!unitsLoading && !unitsError && filteredUnits.length > 0 && (
             <div className="pos-units-table-wrap">
            <table className="pos-table pos-units-table">
                  <thead>
                    <tr>
                      <th>Product</th>
                      <th>Units sold</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredUnits.map((item) => (
                      <tr key={item.productId}>
                        <td><b>{item.name}</b></td>
                        <td><b>{item.quantitySold.toLocaleString(undefined, { maximumFractionDigits: 3 })}</b></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {!unitsLoading && !unitsError && filteredUnits.length === 0 && (
              <p className="pos-history-empty">
                {unitsQuery.trim()
                  ? 'No products match your search.'
                  : 'No recorded units sold in this period.'}
              </p>
            )}

            <p className="pos-history-footnote">
              This report counts quantities from recorded sales. It does not represent current stock.
            </p>
          </section>

          <section className="panel pos-recent-sales">
            <div className="pos-panel-heading pos-receipts-heading"><div><h3>Recent receipts</h3><span>All saved sales · newest first</span></div><label className="pos-recent-search"><Search size={14} /><input value={recentQuery} onChange={(event) => setRecentQuery(event.target.value)} placeholder="Receipt no." aria-label="Search receipts by receipt number" /><span className="pos-visually-hidden">Search receipts by receipt number</span></label></div>
            <UnitsReportRangeControls
            label="Receipt history"
            preset={receiptPreset}
            setPreset={setReceiptPreset}
            customFrom={receiptFrom}
            setCustomFrom={setReceiptFrom}
            customTo={receiptTo}
            setCustomTo={setReceiptTo}
            />
            <div className="pos-receipts-scroll" aria-live="polite">
              {recentLoading && recentSales.length === 0 && <p className="pos-history-empty">Loading receipts…</p>}
              {recentError && <p className="pos-error pos-history-empty" role="alert">{recentError}</p>}
              {visibleReceipts.map((sale) => <SaleHistoryRow key={sale.id} sale={sale} currency={currency} printing={printing} onReprint={() => void printSale(sale)} onOpen={() => openReceipt(sale)} />)}
              {archiveLoading && <p className="pos-history-empty" role="status">Loading receipts…</p>}
              {archiveError && <p className="pos-error pos-history-empty" role="alert">{archiveError}</p>}
              {!recentLoading && !archiveLoading && visibleReceipts.length === 0 && <p className="pos-history-empty">{normalizedReceiptQuery ? 'No receipts match that number.' : 'Completed receipts will appear here.'}</p>}
              {archiveHasMore && archiveSearch === recentQuery && <div className="pos-history-load-more"><button type="button" className="secondary-button" onClick={() => void loadArchivePage(archiveCursor)} disabled={archiveLoading}>{archiveLoading ? 'Loading…' : 'Load older receipts'}</button></div>}
            </div>
          </section>
        </aside>
      </div>

      {printRequest && <div className="receipt-print">
        <header><h1><span>Electric</span><span>House</span></h1><p className="receipt-document-title">SALES RECEIPT</p></header>
        <div className="receipt-meta"><span>Receipt: {printRequest.sale.receiptNumber}</span><span>{formatSaleDate(printRequest.sale.createdAt)}</span>{(printRequest.sale.customerName || printRequest.sale.customerPhone) && <span>{printRequest.sale.customerName ? `Customer: ${printRequest.sale.customerName}` : ''}{printRequest.sale.customerName && printRequest.sale.customerPhone ? ' · ' : ''}{printRequest.sale.customerPhone ? `Phone: ${printRequest.sale.customerPhone}` : ''}</span>}{printRequest.sale.pendingOrderReference && <span>Order: {printRequest.sale.pendingOrderReference}</span>}{printRequest.sale.localPending && <strong>Pending synchronization</strong>}</div>
        <table><thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Total</th></tr></thead><tbody>
          {printRequest.sale.items.map((item) => <tr key={item.productId}><td>{item.name}<small>{item.sku}{item.barcode ? ` · ${item.barcode}` : ''}</small></td><td>{item.quantity}</td><td>{moneyMinor(item.unitPriceMinor, printRequest.sale.currency)}</td><td>{moneyMinor(item.lineTotalMinor, printRequest.sale.currency)}</td></tr>)}
        </tbody></table>
        <div className="receipt-total"><span>Subtotal</span><b>{moneyMinor(printRequest.sale.subtotalMinor, printRequest.sale.currency)}</b></div>
        {printRequest.sale.discountMinor > 0 && <div className="receipt-total"><span>Discount {printRequest.sale.discountType === 'percentage' ? `(${printRequest.sale.discountValue ?? 0}%)` : printRequest.sale.discountType === 'fixed' ? '(Fixed)' : ''}</span><b>−{moneyMinor(printRequest.sale.discountMinor, printRequest.sale.currency)}</b></div>}
        {printRequest.sale.taxMinor > 0 && <div className="receipt-total"><span>Tax</span><b>{moneyMinor(printRequest.sale.taxMinor, printRequest.sale.currency)}</b></div>}
        <div className="receipt-total receipt-final-total"><span>Total</span><b>{moneyMinor(printRequest.sale.totalMinor, printRequest.sale.currency)}</b></div>
        <div className="receipt-payment">{printRequest.sale.payment.method === 'debt-settlement' ? <><span><b>Payment method:</b> Debt settlement · Paid</span><span><b>Amount settled:</b> {moneyMinor(printRequest.sale.payment.amountTenderedMinor, printRequest.sale.currency)}</span></> : <><span><b>Payment method:</b> {printRequest.sale.payment.method === 'cash+transfer' ? 'Cash + Transfer' : printRequest.sale.payment.method === 'transfer' ? 'Transfer' : 'Cash'} · Paid</span><span><b>Cash received:</b> {moneyMinor(printRequest.sale.payment.cashReceivedMinor ?? (printRequest.sale.payment.method === 'cash' ? printRequest.sale.payment.amountTenderedMinor : 0), printRequest.sale.currency)}</span>{printRequest.sale.payment.method !== 'cash' && <span><b>Transfer received:</b> {moneyMinor(printRequest.sale.payment.transferReceivedMinor ?? 0, printRequest.sale.currency)}</span>}<span><b>Total received:</b> {moneyMinor(printRequest.sale.payment.amountTenderedMinor, printRequest.sale.currency)}</span><span><b>Change:</b> {moneyMinor(printRequest.sale.payment.changeMinor, printRequest.sale.currency)}</span></>}</div>
        <p className="receipt-thanks">Thank you for your purchase.</p>
      </div>}

            {unitsPrintRequest && (
        <div className="receipt-print receipt-units-report">
          <header>
            <h1><span>Electric</span><span>House</span></h1>
            <p className="receipt-document-title">UNITS SOLD REPORT</p>
          </header>

          <div className="receipt-meta">
            <span>Workspace: {unitsPrintRequest.workspace}</span>
            <span>From: {displaySalesDate(formatSalesDateInput(unitsPrintRequest.from))}</span>
            <span>
              To: {displaySalesDate(
                formatSalesDateInput(
                  new Date(
                    unitsPrintRequest.to.getFullYear(),
                    unitsPrintRequest.to.getMonth(),
                    unitsPrintRequest.to.getDate() - 1,
                  ),
                ),
              )}
            </span>
            <span>Printed: {unitsPrintRequest.printedAt}</span>
          </div>

          <table className="receipt-units-table">
            <thead>
              <tr>
                <th>Product</th>
                <th>Qty</th>
              </tr>
            </thead>
            <tbody>
              {unitsPrintRequest.items.map((item) => (
                <tr key={item.productId}>
                  <td>{item.name}</td>
                  <td>
                    {item.quantitySold.toLocaleString(undefined, {
                      maximumFractionDigits: 3,
                    })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="receipt-total">
            <span>Products</span>
            <b>{unitsPrintRequest.productCount}</b>
          </div>

          <div className="receipt-total receipt-final-total">
            <span>Total units</span>
            <b>
              {unitsPrintRequest.totalUnits.toLocaleString(undefined, {
                maximumFractionDigits: 3,
              })}
            </b>
          </div>

          <p className="receipt-thanks">
            Reference only · Quantities reflect recorded sales, not current stock.
          </p>
        </div>
      )}
    </section>}
  </>
}

function parseSalesDate(value: string): Date | undefined {
  if (!value) return undefined

  const [year, month, day] = value.split('-').map(Number)
  if (!year || !month || !day) return undefined

  return new Date(year, month - 1, day)
}

function formatSalesDateInput(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')

  return `${year}-${month}-${day}`
}

function displaySalesDate(value: string): string {
  const date = parseSalesDate(value)

  return date
    ? date.toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : 'Select date'
}

function SalesRangeControls({ preset, setPreset, customFrom, setCustomFrom, customTo, setCustomTo }: {
  preset: SalesPreset
  setPreset: (value: SalesPreset) => void
  customFrom: string
  setCustomFrom: (value: string) => void
  customTo: string
  setCustomTo: (value: string) => void
}) {
  const [openCalendar, setOpenCalendar] = useState<'from' | 'to' | null>(null)

  const fromDate = parseSalesDate(customFrom)
  const toDate = parseSalesDate(customTo)

  return (
    <div className="pos-sales-filters">
      <label>
        <CalendarDays size={14} />
        <span className="pos-visually-hidden">Sales date range</span>
        <select
          aria-label="Sales date range"
          value={preset}
          onChange={(event) => {
            setOpenCalendar(null)
            setPreset(event.target.value as SalesPreset)
          }}
        >
          <option value="today">Today</option>
          <option value="yesterday">Yesterday</option>
          <option value="this-week">This week</option>
          <option value="last-week">Last week</option>
          <option value="this-month">This month</option>
          <option value="last-month">Last month</option>
          <option value="custom">Custom range</option>
        </select>
      </label>

      {preset === 'custom' && (
        <>
          <div className="pos-sales-date-field">
            <button
              type="button"
              className="pos-sales-date-trigger"
              aria-label="Choose start date"
              aria-haspopup="dialog"
              aria-expanded={openCalendar === 'from'}
              onClick={() =>
                setOpenCalendar(openCalendar === 'from' ? null : 'from')
              }
            >
              <CalendarDays size={14} />
              <span>From: {displaySalesDate(customFrom)}</span>
            </button>

            {openCalendar === 'from' && (
              <div className="pos-sales-calendar-popup" role="dialog" aria-label="Choose start date">
                <DayPicker
                  mode="single"
                  selected={fromDate}
                  defaultMonth={fromDate || new Date()}
                  disabled={toDate ? { after: toDate } : undefined}
                  onSelect={(date) => {
                    if (!date) return
                    setCustomFrom(formatSalesDateInput(date))
                    setOpenCalendar(null)
                  }}
                />
              </div>
            )}
          </div>

          <div className="pos-sales-date-field">
            <button
              type="button"
              className="pos-sales-date-trigger"
              aria-label="Choose end date"
              aria-haspopup="dialog"
              aria-expanded={openCalendar === 'to'}
              onClick={() =>
                setOpenCalendar(openCalendar === 'to' ? null : 'to')
              }
            >
              <CalendarDays size={14} />
              <span>To: {displaySalesDate(customTo)}</span>
            </button>

            {openCalendar === 'to' && (
              <div className="pos-sales-calendar-popup" role="dialog" aria-label="Choose end date">
                <DayPicker
                  mode="single"
                  selected={toDate}
                  defaultMonth={toDate || fromDate || new Date()}
                  disabled={fromDate ? { before: fromDate } : undefined}
                  onSelect={(date) => {
                    if (!date) return
                    setCustomTo(formatSalesDateInput(date))
                    setOpenCalendar(null)
                  }}
                />
              </div>
            )}
          </div>
        </>
      )}

      {preset !== 'today' && (
        <button
          type="button"
          className="pos-reset-date"
          onClick={() => {
            setOpenCalendar(null)
            setCustomFrom('')
            setCustomTo('')
            setPreset('today')
          }}
        >
          Today
        </button>
      )}
    </div>
  )
}


function UnitsReportRangeControls({
  label,
  preset,
  setPreset,
  customFrom,
  setCustomFrom,
  customTo,
  setCustomTo,
}: {
   label: string
  preset: UnitsReportPreset
  setPreset: (value: UnitsReportPreset) => void
  customFrom: string
  setCustomFrom: (value: string) => void
  customTo: string
  setCustomTo: (value: string) => void
}) {
  const [openCalendar, setOpenCalendar] = useState<'from' | 'to' | null>(null)

  const fromDate = parseSalesDate(customFrom)
  const toDate = parseSalesDate(customTo)

  return (
    <div className="pos-sales-filters">
      <label>
        <CalendarDays size={14} />
        <span className="pos-visually-hidden">{label} date range</span>
        <select
          aria-label={`${label} date range`}
          value={preset}
          onChange={(event) => {
            setOpenCalendar(null)
            setPreset(event.target.value as UnitsReportPreset)
          }}
        >
          <option value="today">Today</option>
          <option value="custom">Custom range</option>
        </select>
      </label>

      {preset === 'custom' && (
        <>
          <div className="pos-sales-date-field">
            <button
              type="button"
              className="pos-sales-date-trigger"
              aria-label={`Choose ${label.toLowerCase()} start date`}
              aria-haspopup="dialog"
              aria-expanded={openCalendar === 'from'}
              onClick={() =>
                setOpenCalendar(openCalendar === 'from' ? null : 'from')
              }
            >
              <CalendarDays size={14} />
              <span>From: {displaySalesDate(customFrom)}</span>
            </button>

            {openCalendar === 'from' && (
              <div className="pos-sales-calendar-popup" role="dialog" aria-label={`Choose ${label.toLowerCase()} start date`}>
                <DayPicker
                  mode="single"
                  selected={fromDate}
                  defaultMonth={fromDate || new Date()}
                  disabled={toDate ? { after: toDate } : undefined}
                  onSelect={(date) => {
                    if (!date) return
                    setCustomFrom(formatSalesDateInput(date))
                    setOpenCalendar(null)
                  }}
                />
              </div>
            )}
          </div>

          <div className="pos-sales-date-field">
            <button
              type="button"
              className="pos-sales-date-trigger"
             aria-label={`Choose ${label.toLowerCase()} end date`}
              aria-haspopup="dialog"
              aria-expanded={openCalendar === 'to'}
              onClick={() =>
                setOpenCalendar(openCalendar === 'to' ? null : 'to')
              }
            >
              <CalendarDays size={14} />
              <span>To: {displaySalesDate(customTo)}</span>
            </button>

            {openCalendar === 'to' && (
              <div className="pos-sales-calendar-popup" role="dialog" aria-label={`Choose ${label.toLowerCase()} end date`}>
                <DayPicker
                  mode="single"
                  selected={toDate}
                  defaultMonth={toDate || fromDate || new Date()}
                  disabled={fromDate ? { before: fromDate } : undefined}
                  onSelect={(date) => {
                    if (!date) return
                    setCustomTo(formatSalesDateInput(date))
                    setOpenCalendar(null)
                  }}
                />
              </div>
            )}
          </div>
        </>
      )}

      {preset === 'custom' && (
        <button
          type="button"
          className="pos-reset-date"
          onClick={() => {
            setOpenCalendar(null)
            setCustomFrom('')
            setCustomTo('')
            setPreset('today')
          }}
        >
          Today
        </button>
      )}
    </div>
  )
}



function DailyMoneyAnalysis({ currency }: { currency: string }) {
  const localKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  const parseLocalDate = (key: string) => {
    const [year, month, day] = key.split('-').map(Number)
    return new Date(year, month - 1, day)
  }
  const displayLocalDate = (key: string) =>
    parseLocalDate(key).toLocaleDateString(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    })
  const [dateMode, setDateMode] = useState<'today' | 'custom'>('today')
  const [openCalendar, setOpenCalendar] = useState<'from' | 'to' | null>(null)
  const [from, setFrom] = useState(localKey(new Date()))
  const [to, setTo] = useState(localKey(new Date()))
  const [method, setMethod] = useState<'all' | 'cash' | 'transfer'>('all')
  const [summary, setSummary] = useState<DailyMoneySummary | null>(null)
  const [queueVersion, setQueueVersion] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  useEffect(() => {
    let cancelled = false
    const parse = (key: string) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d) }
    if (!from || !to || from > to) { setSummary(null); setError('Choose a valid date range.'); setLoading(false); return }
    const start = parse(from), end = parse(to); end.setDate(end.getDate() + 1)
    setLoading(true); setError(''); setSummary(null)
    const mergePending = async (base: DailyMoneySummary) => {
      const [queued, localSales, localExpenses, localDebts, localOrders] = await Promise.all([listQueuedOperations().catch(() => []), readLocalCollection<Sale>('sales').catch(() => []), readLocalCollection<Record<string, unknown>>('expenses').catch(() => []), readLocalCollection<Debt>('debts').catch(() => []), readLocalCollection<PendingOrder>('pendingOrders').catch(() => [])])
      const pendingSales = new Set(queued.filter((operation) => operation.type === 'sale.create' && operation.status !== 'synchronized').map((operation) => operation.recordId ?? operation.id))
      const pendingExpenses = new Set(queued.filter((operation) => operation.type === 'expense.create' && operation.status !== 'synchronized').map((operation) => operation.recordId ?? operation.id))
      const pendingDebtIds = new Set(queued.filter((operation) => operation.type === 'debt.payment' && operation.status !== 'synchronized').map((operation) => String(operation.recordId ?? operation.id)))
      const pendingProcurementPaymentIds = new Set(queued.filter((operation) => operation.type === 'pending-order.payment' && operation.status !== 'synchronized').map((operation) => String(operation.payload?.paymentId ?? operation.id)))
      const confirmedSales = new Set(base.confirmedSaleIds ?? []), confirmedExpenses = new Set(base.confirmedExpenseIds ?? [])
      const confirmedDebtPayments = new Set(base.confirmedDebtPaymentIds ?? [])
      const confirmedProcurementPayments = new Set(base.confirmedProcurementPaymentIds ?? [])
      const adjustments = { partPaymentsReceivedMinor: 0, cashReceivedMinor: 0, transferReceivedMinor: 0, discountMinor: 0, changeMinor: 0, totalSalesMinor: 0, expensesMinor: 0, cashExpensesMinor: 0, transferExpensesMinor: 0 }
      for (const sale of localSales) {
        if (!pendingSales.has(sale.id) || confirmedSales.has(sale.id) || Date.parse(sale.createdAt) < start.getTime() || Date.parse(sale.createdAt) >= end.getTime()) continue
        if (sale.payment.method === 'debt-settlement' || sale.sourceType === 'debt-settlement' || sale.pendingOrderId) continue
        const cash = sale.payment.cashReceivedMinor ?? (sale.payment.method === 'transfer' ? 0 : Math.max(0, sale.payment.amountTenderedMinor - (sale.payment.transferReceivedMinor ?? 0)))
        const transfer = sale.payment.transferReceivedMinor ?? (sale.payment.method === 'transfer' ? sale.payment.amountTenderedMinor : 0)
        adjustments.cashReceivedMinor += cash; adjustments.transferReceivedMinor += transfer; adjustments.changeMinor += sale.payment.changeMinor
        adjustments.discountMinor += sale.discountMinor; adjustments.totalSalesMinor += sale.totalMinor
      }
      for (const debt of localDebts) {
        if (!pendingDebtIds.has(String(debt.id))) continue
        for (const payment of debt.payments ?? []) {
          const id = String(payment.id)
          const at = Date.parse(payment.date)
          const amountMinor = Math.round(Number(payment.amount) * 100)
          if (confirmedDebtPayments.has(id) || !Number.isFinite(at) || at < start.getTime() || at >= end.getTime() || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) continue
          adjustments.partPaymentsReceivedMinor += amountMinor
          adjustments.totalSalesMinor += amountMinor
        }
      }
      for (const order of localOrders) {
        for (const payment of order.payments ?? []) {
          const id = String(payment.id)
          const at = Date.parse(payment.createdAt)
          if (!pendingProcurementPaymentIds.has(id) || confirmedProcurementPayments.has(id) || !Number.isFinite(at) || at < start.getTime() || at >= end.getTime() || !Number.isSafeInteger(payment.amountMinor) || payment.amountMinor <= 0) continue
          adjustments.partPaymentsReceivedMinor += payment.amountMinor
          adjustments.totalSalesMinor += payment.amountMinor
        }
      }
      for (const expense of localExpenses) {
        const id = String(expense.id ?? '')
        const at = String(expense.expenseAt ?? expense.createdAt ?? '')
        const amount = Number(expense.amountMinor)
        if (!pendingExpenses.has(id) || confirmedExpenses.has(id) || expense.voided === true || !Number.isSafeInteger(amount) || Date.parse(at) < start.getTime() || Date.parse(at) >= end.getTime()) continue
        if (expense.entryType === 'opening-cash') {
          adjustments.cashReceivedMinor += amount
          continue
        }
        adjustments.expensesMinor += amount
        if (expense.paymentMethod === 'cash') adjustments.cashExpensesMinor += amount
        else if (expense.paymentMethod === 'transfer') adjustments.transferExpensesMinor += amount
      }
      const values = { ...base, ...Object.fromEntries(Object.entries(adjustments).map(([key, amount]) => [key, Number(base[key as keyof typeof base] ?? 0) + amount])) } as DailyMoneySummary
      values.expectedPhysicalCashMinor = values.cashReceivedMinor - values.changeMinor - values.cashExpensesMinor
      return values
    }
    fetch(`/api/financial-summary?from=${encodeURIComponent(start.toISOString())}&to=${encodeURIComponent(end.toISOString())}`, { cache: 'no-store' })
      .then(async (response) => { const data = await response.json().catch(() => null); if (!response.ok) throw new Error(data?.message ?? 'Daily analysis could not be loaded.'); const confirmed = { ...(data as DailyMoneySummary), id: `${from}:${to}` }; await writeLocalRecord('financialSummaries', confirmed.id!, confirmed, false).catch(() => undefined); const merged = await mergePending(confirmed); if (!cancelled) setSummary(merged) })
      .catch(async (cause) => { const cached = (await readLocalCollection<DailyMoneySummary & { id: string }>('financialSummaries').catch(() => [])).find((row) => row.id === `${from}:${to}`); if (cached && !cancelled) setSummary(await mergePending(cached)); if (!cancelled) setError(cause instanceof Error ? `${cause.message} Showing the last saved summary and locally queued records where available.` : 'Daily analysis could not be loaded.') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [from, to, queueVersion])
  useEffect(() => { const changed = () => setQueueVersion((value) => value + 1); window.addEventListener('electric-house-queue-changed', changed); return () => window.removeEventListener('electric-house-queue-changed', changed) }, [])
  const allCards: Array<[string, number]> = [
    ['Part payments received', summary?.partPaymentsReceivedMinor ?? 0],
    ['Cash received', summary?.cashReceivedMinor ?? 0], ['Transfer received', summary?.transferReceivedMinor ?? 0],
    ['Discounts', summary?.discountMinor ?? 0], ['Change given', summary?.changeMinor ?? 0],
    ['Total sales', summary?.totalSalesMinor ?? 0], ['Expenses', summary?.expensesMinor ?? 0],
    ['Expected physical cash', summary?.expectedPhysicalCashMinor ?? 0],
  ]
  const cards = allCards.filter(([label]) => label === 'Part payments received' || method === 'all' || (method === 'cash' ? label !== 'Transfer received' : label !== 'Cash received'))
  return <section className="panel mb-4 p-4" aria-labelledby="daily-money-title">
    <div className="mb-3 flex flex-wrap items-start justify-between gap-3"><div><h3 id="daily-money-title" className="text-base font-semibold">Daily money analysis</h3><p className="text-xs text-slate-500">Expected cash = cash received − cash change − cash expenses.</p></div><div className="flex flex-wrap gap-2"><label className="sr-only" htmlFor="money-method">Payment method filter</label><select id="money-method" value={method} onChange={(event) => setMethod(event.target.value as 'all' | 'cash' | 'transfer')} className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm"><option value="all">All payments</option><option value="cash">Cash</option><option value="transfer">Transfer</option></select><label className="sr-only" htmlFor="money-period">Date filter</label><select id="money-period" value={dateMode} onChange={(event) => { const next = event.target.value as 'today' | 'custom'; setDateMode(next); if (next === 'today') { const today = localKey(new Date()); setFrom(today); setTo(today) } }} className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm"><option value="today">Today</option><option value="custom">Custom date range</option></select>{dateMode === 'custom' && <>
        <div className="pos-sales-date-field">
          <button
            type="button"
            className="pos-sales-date-trigger"
            aria-label="Choose analysis start date"
            aria-haspopup="dialog"
            aria-expanded={openCalendar === 'from'}
            onClick={() => setOpenCalendar(openCalendar === 'from' ? null : 'from')}
          >
            <CalendarDays size={14} />
            <span>From: {displayLocalDate(from)}</span>
          </button>
          {openCalendar === 'from' && (
            <div className="pos-sales-calendar-popup" role="dialog" aria-label="Choose analysis start date">
              <DayPicker
                mode="single"
                selected={parseLocalDate(from)}
                defaultMonth={parseLocalDate(from)}
                disabled={{ after: parseLocalDate(to) }}
                onSelect={(date) => {
                  if (!date) return
                  setFrom(localKey(date))
                  setOpenCalendar(null)
                }}
              />
            </div>
          )}
        </div>

        <div className="pos-sales-date-field">
          <button
            type="button"
            className="pos-sales-date-trigger"
            aria-label="Choose analysis end date"
            aria-haspopup="dialog"
            aria-expanded={openCalendar === 'to'}
            onClick={() => setOpenCalendar(openCalendar === 'to' ? null : 'to')}
          >
            <CalendarDays size={14} />
            <span>To: {displayLocalDate(to)}</span>
          </button>
          {openCalendar === 'to' && (
            <div className="pos-sales-calendar-popup" role="dialog" aria-label="Choose analysis end date">
              <DayPicker
                mode="single"
                selected={parseLocalDate(to)}
                defaultMonth={parseLocalDate(to)}
                disabled={{ before: parseLocalDate(from) }}
                onSelect={(date) => {
                  if (!date) return
                  setTo(localKey(date))
                  setOpenCalendar(null)
                }}
              />
            </div>
          )}
        </div>
      </>}</div></div>
    {error && <p className="mb-2 text-sm text-red-600" role="alert">{error}</p>}
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">{cards.map(([label, value]) => <article key={label} className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-900/30"><span className="block text-xs text-slate-500">{label}</span><strong className={`mt-1 block text-sm sm:text-base ${label === 'Expected physical cash' ? 'text-[#2e5035]' : ''}`}>{loading ? 'Loading…' : summary ? moneyMinor(value, currency) : '—'}</strong></article>)}</div>
    {summary && <p className="mt-2 text-xs text-slate-500">Cash expenses {moneyMinor(summary.cashExpensesMinor, currency)} · Transfer expenses {moneyMinor(summary.transferExpensesMinor, currency)} · Pending offline records are shown in Sync Center and are not included until confirmed.</p>}
  </section>
}

function SaleHistoryRow({ sale, currency, printing, onReprint, onOpen }: { sale: Sale; currency: string; printing: boolean; onReprint: () => void; onOpen: () => void }) {
  const itemSummary = sale.items.map((item) => `${item.name} × ${item.quantity}`).join(', ')
  return <article className="pos-history-row pos-sale-history-row"><div><b>{sale.receiptNumber}</b><small>{sale.localPending ? 'Pending synchronization · ' : ''}{formatSaleDate(sale.createdAt)} · {sale.items.length} item line{sale.items.length === 1 ? '' : 's'}{itemSummary ? ` · ${itemSummary}` : ''}</small><strong>{moneyMinor(sale.totalMinor, sale.currency || currency)}</strong><em>{sale.payment.method === 'debt-settlement' ? 'Debt settlement' : sale.payment.method} · {sale.payment.status}</em></div><button className="pos-icon-action" type="button" onClick={onReprint} disabled={printing} aria-label={`Reprint saved receipt ${sale.receiptNumber} on Bluetooth printer`}><Printer /></button><button className="pos-icon-action" type="button" onClick={onOpen} aria-label={`Open saved receipt ${sale.receiptNumber} for browser printing`}><FileDown /></button></article>
}
