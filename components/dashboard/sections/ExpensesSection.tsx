'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CalendarDays, Check, Search, Wallet } from 'lucide-react'
import { DayPicker } from 'react-day-picker'
import { money } from '../utils'
import { cacheServerCollection, readLocalCollection, saveLocalRecordAndOperation, shouldAttemptServerRequest, shouldQueueAfterServerFailure, writeLocalRecord } from '@/lib/offline-queue'

type Expense = { id: string; name: string; description: string; entryType?: 'expense' | 'opening-cash'; paymentMethod?: 'cash' | 'transfer'; voided?: boolean; amountMinor: number; expenseAt?: string; createdAt: string; createdByUserId?: string; createdByEmail?: string; createdByRole?: string; syncStatus?: string }
const localDate = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const parseDate = (value: string) => { const [y, m, d] = value.split('-').map(Number); return new Date(y, m - 1, d) }
const formatDateInput = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const displayExpenseDate = (value: string) => parseDate(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

export function ExpensesSection({ currency, user }: { currency: string; user: { email: string; userId?: string; role: 'admin' | 'manager' | 'salesperson' } }) {
  const ownerKey = user.role === 'admin' ? `admin:${user.email.trim().toLowerCase()}` : user.userId ? `staff:${user.userId}` : null
  const savingLock = useRef(false)
  const [openCalendar, setOpenCalendar] = useState<'from' | 'to' | null>(null)
  const [records, setRecords] = useState<Expense[]>([]), [name, setName] = useState(''), [description, setDescription] = useState(''), [amount, setAmount] = useState(''), [showComposer, setShowComposer] = useState(false), [from, setFrom] = useState(localDate()), [to, setTo] = useState(localDate()), [search, setSearch] = useState(''), [selected, setSelected] = useState<Expense | null>(null), [loading, setLoading] = useState(true), [saving, setSaving] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState('')
  const [activeTab, setActiveTab] = useState<'expenses' | 'opening-cash'>('expenses')
  const [showOpeningComposer, setShowOpeningComposer] = useState(false)
  const [openingName, setOpeningName] = useState('')
  const [openingAmount, setOpeningAmount] = useState('')
  const [openingSaving, setOpeningSaving] = useState(false)
  const [openingError, setOpeningError] = useState('')
  const [openingMessage, setOpeningMessage] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const start = parseDate(from), end = parseDate(to); end.setDate(end.getDate() + 1)
      if (start >= end) throw new Error('Choose a valid date range.')
      const response = await fetch(`/api/expenses?from=${encodeURIComponent(start.toISOString())}&to=${encodeURIComponent(end.toISOString())}`, { cache: 'no-store' })
      if (!response.ok) throw new Error('Expenses could not be loaded from the server.')
      const rows = await response.json() as Expense[]; await cacheServerCollection('expenses', rows as unknown as Array<Expense & Record<string, unknown>>); const local = await readLocalCollection<Expense>('expenses').catch(() => []); const pending = local.filter((row) => row.syncStatus !== 'Synced'); const byId = new Map([...pending, ...rows].map((row) => [row.id, row])); const startMs = start.getTime(), endMs = end.getTime(); setRecords([...byId.values()].filter((row) => Date.parse(row.expenseAt ?? row.createdAt) >= startMs && Date.parse(row.expenseAt ?? row.createdAt) < endMs).sort((a, b) => Date.parse(b.expenseAt ?? b.createdAt) - Date.parse(a.expenseAt ?? a.createdAt)))
    } catch (cause) {
      const rows = await readLocalCollection<Expense>('expenses').catch(() => [])
      const start = parseDate(from).getTime(), end = parseDate(to); end.setDate(end.getDate() + 1)
      setRecords(rows.filter((row) => Date.parse(row.expenseAt ?? row.createdAt) >= start && Date.parse(row.expenseAt ?? row.createdAt) < end.getTime()))
      if (!rows.length && cause instanceof Error) setError(cause.message)
    } finally { setLoading(false) }
  }, [from, to])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    const openComposer = () => {
      setError('')
      setMessage('')
      setShowComposer(true)
    }
    window.addEventListener('electric-house-open-expense', openComposer)
    return () => window.removeEventListener('electric-house-open-expense', openComposer)
  }, [])

  useEffect(() => { const changed = () => void load(); window.addEventListener('electric-house-queue-changed', changed); return () => window.removeEventListener('electric-house-queue-changed', changed) }, [load])
  useEffect(() => { if (selected) { const latest = records.find((row) => row.id === selected.id); if (latest && latest !== selected) setSelected(latest) } }, [records, selected])
  const total = useMemo(
    () => records.reduce((sum, row) => sum + (row.entryType === 'opening-cash' ? 0 : row.amountMinor), 0),
    [records]
  )
  const save = async (event: React.FormEvent) => {
    event.preventDefault(); setError(''); setMessage('')
    if (savingLock.current) return
    const numeric = Number(amount)
    if (!name.trim() || !description.trim() || !Number.isFinite(numeric) || numeric <= 0 || Math.abs(numeric * 100 - Math.round(numeric * 100)) > 1e-6) { setError('Enter a name, description and valid amount.'); return }
    savingLock.current = true; setSaving(true)
    try {
      const id = crypto.randomUUID(), at = new Date().toISOString()
      const payload = { operationId: id, name: name.trim(), description: description.trim(), amountMinor: Math.round(numeric * 100), expenseDate: at }
      const local: Expense = { id, name: payload.name, description: payload.description, amountMinor: payload.amountMinor, expenseAt: at, createdAt: new Date().toISOString(), createdByUserId: user.userId ?? 'env-admin', createdByEmail: user.email, createdByRole: user.role, syncStatus: 'Pending Sync' }
      const offline = async () => { await saveLocalRecordAndOperation('expenses', id, local, { id, type: 'expense.create', label: `Expense ${name.trim()}`, target: '/api/expenses', method: 'POST', payload, recordCollection: 'expenses', recordId: id, ...(ownerKey ? { ownerKey } : {}) }); window.dispatchEvent(new Event('electric-house-queue-changed')) }
      let saved = local
      if (shouldAttemptServerRequest()) {
        let response: Response | null = null
        try { response = await fetch('/api/expenses', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }) }
        catch (cause) { if (!(cause instanceof TypeError)) throw cause }
        if (!response) await offline()
        else if (response.ok) { saved = await response.json() as Expense; await writeLocalRecord('expenses', id, saved, false) }
        else if (await shouldQueueAfterServerFailure(response)) await offline()
        else { const result = await response.json().catch(() => null); throw new Error(result?.message ?? 'Expense could not be saved.') }
      } else await offline()
      setRecords((current) => [saved, ...current.filter((row) => row.id !== id)]); setName(''); setDescription(''); setAmount(''); setShowComposer(false); setMessage(saved.syncStatus === 'Pending Sync' ? 'Expense saved on this device and waiting to sync.' : 'Expense saved.')
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Expense could not be saved.') } finally { savingLock.current = false; setSaving(false) }
  }
  const saveOpeningCash = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setOpeningError('')
    setOpeningMessage('')
    if (savingLock.current) return

    const openingDate = localDate()
    const personName = openingName.trim()
    const numeric = Number(openingAmount)
    const amountMinor = Math.round(numeric * 100)
    if (!personName || !Number.isFinite(parseDate(openingDate).getTime()) ||
        !Number.isFinite(numeric) || numeric <= 0 ||
        !Number.isSafeInteger(amountMinor) || Math.abs(numeric * 100 - amountMinor) > 1e-6) {
      setOpeningError("Select a valid date, enter the person's name and amount.")
      return
    }

    savingLock.current = true
    setOpeningSaving(true)
    try {
      const localRows = await readLocalCollection<Expense>('expenses').catch(() => [])
      const duplicate = localRows.some((row) =>
        row.entryType === 'opening-cash' &&
        row.voided !== true &&
        formatDateInput(new Date(row.expenseAt ?? row.createdAt)) === openingDate
      )
      if (duplicate) throw new Error('Opening Cash has already been recorded for this date.')

      const id = crypto.randomUUID()
      const expenseAt = new Date(`${openingDate}T12:00:00`).toISOString()
      const payload = {
        operationId: id,
        name: personName,
        description: `Opening cash carried forward by ${personName} for ${openingDate}`,
        amountMinor,
        expenseDate: expenseAt,
        entryType: 'opening-cash' as const,
      }
      const local: Expense = {
        id,
        name: payload.name,
        description: payload.description,
        amountMinor,
        entryType: 'opening-cash',
        paymentMethod: 'cash',
        expenseAt,
        createdAt: new Date().toISOString(),
        createdByUserId: user.userId ?? 'env-admin',
        createdByEmail: user.email,
        createdByRole: user.role,
        syncStatus: 'Pending Sync',
      }
      const offline = async () => {
        await saveLocalRecordAndOperation('expenses', id, local, {
          id,
          type: 'expense.create',
          label: `Opening Cash for ${openingDate}`,
          target: '/api/expenses',
          method: 'POST',
          payload,
          recordCollection: 'expenses',
          recordId: id,
          ...(ownerKey ? { ownerKey } : {}),
        })
        window.dispatchEvent(new Event('electric-house-queue-changed'))
      }

      let saved = local
      if (shouldAttemptServerRequest()) {
        let response: Response | null = null
        try {
          response = await fetch('/api/expenses', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          })
        } catch (cause) {
          if (!(cause instanceof TypeError)) throw cause
        }

        if (!response) await offline()
        else if (response.ok) {
          saved = await response.json() as Expense
          await writeLocalRecord('expenses', id, saved, false)
        } else if (await shouldQueueAfterServerFailure(response)) {
          await offline()
        } else {
          const result = await response.json().catch(() => null)
          throw new Error(result?.message ?? 'Opening Cash could not be saved.')
        }
      } else {
        await offline()
      }

      setOpeningName('')
      setOpeningAmount('')
      setShowOpeningComposer(false)
      setFrom(openingDate)
      setTo(openingDate)
      setRecords((current) => [saved, ...current.filter((row) => row.id !== id)])
      setOpeningMessage(saved.syncStatus === 'Pending Sync'
        ? 'Opening Cash saved on this device and waiting to sync.'
        : 'Opening Cash saved and added to expenses.')
    } catch (cause) {
      setOpeningError(cause instanceof Error ? cause.message : 'Opening Cash could not be saved.')
    } finally {
      savingLock.current = false
      setOpeningSaving(false)
    }
  }

  const filteredRecords = records.filter((row) =>
    row.entryType !== 'opening-cash' &&
    `${row.name} ${row.description} ${row.id} ${row.createdByEmail ?? ''}`
      .toLowerCase()
      .includes(search.trim().toLowerCase())
  )

  const openingCashRecords = records.filter((row) => row.entryType === 'opening-cash')
  const openingCashTotal = openingCashRecords.reduce((sum, row) => sum + row.amountMinor, 0)

  return (
    <div className="expenses-page">
      <div
        className="debt-total"
        style={{ padding: '24px 28px', marginBottom: 20, borderTop: 0 }}
      >
        <div>
          <span>Total Expenses</span>
          <strong style={{ fontSize: 'clamp(24px, 4vw, 34px)', fontWeight: 700 }}>
            {money(total / 100, currency)}
          </strong>
          <p className="mt-1 text-sm opacity-75">
            {records.filter((row) => row.entryType !== 'opening-cash').length} expense record{records.filter((row) => row.entryType !== 'opening-cash').length === 1 ? '' : 's'} in selected date range
          </p>
        </div>
        <Wallet />
      </div>

      <section className="panel expenses-panel">
        <div className="flex flex-wrap gap-2 border-b border-slate-200 p-3 dark:border-slate-700" role="tablist" aria-label="Expense sections">
          <button type="button" role="tab" aria-selected={activeTab === 'expenses'} className={activeTab === 'expenses' ? 'primary-button' : 'secondary-button'} onClick={() => setActiveTab('expenses')}>Expenses</button>
          <button type="button" role="tab" aria-selected={activeTab === 'opening-cash'} className={activeTab === 'opening-cash' ? 'primary-button' : 'secondary-button'} onClick={() => setActiveTab('opening-cash')}>Opening Cash</button>
        </div>

        {activeTab === 'expenses' && <>
        {message && (
          <p className="expenses-message" role="status">{message}</p>
        )}

        <div className="expenses-toolbar">
          <label className="expenses-search">
            <Search />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search expenses..."
              aria-label="Search expenses"
            />
          </label>

          <div className="pos-sales-date-field">
            <button
              type="button"
              className="pos-sales-date-trigger"
              aria-label="Choose start date"
              aria-haspopup="dialog"
              aria-expanded={openCalendar === 'from'}
              onClick={() => setOpenCalendar(openCalendar === 'from' ? null : 'from')}
            >
              <CalendarDays size={14} />
              <span>From: {displayExpenseDate(from)}</span>
            </button>
            {openCalendar === 'from' && (
              <div className="pos-sales-calendar-popup" role="dialog" aria-label="Choose start date">
                <DayPicker
                  mode="single"
                  selected={parseDate(from)}
                  defaultMonth={parseDate(from)}
                  disabled={{ after: parseDate(to) }}
                  onSelect={(date) => {
                    if (!date) return
                    setFrom(formatDateInput(date))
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
              onClick={() => setOpenCalendar(openCalendar === 'to' ? null : 'to')}
            >
              <CalendarDays size={14} />
              <span>To: {displayExpenseDate(to)}</span>
            </button>
            {openCalendar === 'to' && (
              <div className="pos-sales-calendar-popup" role="dialog" aria-label="Choose end date">
                <DayPicker
                  mode="single"
                  selected={parseDate(to)}
                  defaultMonth={parseDate(to)}
                  disabled={{ before: parseDate(from) }}
                  onSelect={(date) => {
                    if (!date) return
                    setTo(formatDateInput(date))
                    setOpenCalendar(null)
                  }}
                />
              </div>
            )}
          </div>
        </div>

        {error && !showComposer && (
          <p className="field-error px-4 pb-3" role="alert">{error}</p>
        )}

        {loading ? (
          <p className="p-5 text-sm text-slate-500">Loading expenses…</p>
        ) : filteredRecords.length ? (
          <>
            <div className="table-wrap hidden md:block">
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Description</th>
                    <th>Amount</th>
                    <th>Date</th>
                    <th>Recorded by</th>
                    <th>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRecords.map((row) => (
                    <tr key={row.id}>
                      <td>{row.name}</td>
                      <td className="max-w-sm truncate">{row.description}</td>
                      <td><strong>{money(row.amountMinor / 100, currency)}</strong></td>
                      <td>{new Date(row.expenseAt ?? row.createdAt).toLocaleString()}</td>
                      <td>{row.createdByEmail ?? 'This device'}</td>
                      <td>
                        <button
                          className="secondary-button"
                          type="button"
                          onClick={() => setSelected(row)}
                        >
                          View details
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="space-y-3 p-3 md:hidden">
              {filteredRecords.map((row) => (
                <article
                  key={row.id}
                  className="rounded-xl border border-slate-200 p-3 dark:border-slate-700"
                >
                  <div className="flex justify-between gap-3">
                    <b>{row.name}</b>
                    <strong>{money(row.amountMinor / 100, currency)}</strong>
                  </div>
                  <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                    {row.description}
                  </p>
                  <p className="mt-2 text-xs text-slate-500">
                    {new Date(row.expenseAt ?? row.createdAt).toLocaleString()}
                    {' · '}{row.createdByEmail ?? 'This device'}
                  </p>
                  <button
                    className="secondary-button mt-2"
                    type="button"
                    onClick={() => setSelected(row)}
                  >
                    View details
                  </button>
                </article>
              ))}
            </div>
          </>
        ) : (
          <div className="empty">
            <Wallet />
            <b>{search ? 'No matching expenses' : 'No expenses for these dates'}</b>
            <span>Saved expenses will appear here.</span>
          </div>
        )}
        </>}

        {activeTab === 'opening-cash' && (
          <div className="space-y-4 p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="text-lg font-semibold">Opening Cash</h3>
                <p className="mt-1 text-sm text-slate-500">
                  Manage the money carried forward into each business day.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="rounded-xl border border-slate-200 px-4 py-2 dark:border-slate-700">
                  <span className="block text-xs text-slate-500">Total opening cash</span>
                  <strong className="text-lg">{money(openingCashTotal / 100, currency)}</strong>
                </div>
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => {
                    setOpeningError('')
                    setOpeningMessage('')
                    setShowOpeningComposer(true)
                  }}
                >
                  + Add Opening Cash
                </button>
              </div>
            </div>

            {openingMessage && (
              <p className="expenses-message" role="status">{openingMessage}</p>
            )}
            {openingError && !showOpeningComposer && (
              <p className="field-error" role="alert">{openingError}</p>
            )}

            <div className="flex flex-wrap gap-3">
              <div className="pos-sales-date-field">
                <button
                  type="button"
                  className="pos-sales-date-trigger"
                  aria-label="Choose Opening Cash start date"
                  aria-haspopup="dialog"
                  aria-expanded={openCalendar === 'from'}
                  onClick={() => setOpenCalendar(openCalendar === 'from' ? null : 'from')}
                >
                  <CalendarDays size={14} />
                  <span>From: {displayExpenseDate(from)}</span>
                </button>
                {openCalendar === 'from' && (
                  <div className="pos-sales-calendar-popup" role="dialog" aria-label="Choose start date">
                    <DayPicker
                      mode="single"
                      selected={parseDate(from)}
                      defaultMonth={parseDate(from)}
                      disabled={{ after: parseDate(to) }}
                      onSelect={(date) => {
                        if (!date) return
                        setFrom(formatDateInput(date))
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
                  aria-label="Choose Opening Cash end date"
                  aria-haspopup="dialog"
                  aria-expanded={openCalendar === 'to'}
                  onClick={() => setOpenCalendar(openCalendar === 'to' ? null : 'to')}
                >
                  <CalendarDays size={14} />
                  <span>To: {displayExpenseDate(to)}</span>
                </button>
                {openCalendar === 'to' && (
                  <div className="pos-sales-calendar-popup" role="dialog" aria-label="Choose end date">
                    <DayPicker
                      mode="single"
                      selected={parseDate(to)}
                      defaultMonth={parseDate(to)}
                      disabled={{ before: parseDate(from) }}
                      onSelect={(date) => {
                        if (!date) return
                        setTo(formatDateInput(date))
                        setOpenCalendar(null)
                      }}
                    />
                  </div>
                )}
              </div>
            </div>

            <div>
              <div className="mb-3">
                <h4 className="font-semibold">Opening Cash history</h4>
                <p className="text-sm text-slate-500">
                  {openingCashRecords.length} record{openingCashRecords.length === 1 ? '' : 's'} in the selected date range.
                </p>
              </div>

              {loading ? (
                <p className="p-5 text-sm text-slate-500">Loading records…</p>
              ) : openingCashRecords.length ? (
                <div className="table-wrap hidden md:block">
                  <table>
                    <thead>
                      <tr>
                        <th>Person's name</th>
                        <th>Amount</th>
                        <th>Date</th>
                        <th>Recorded by</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {openingCashRecords.map((row) => (
                        <tr key={row.id}>
                          <td><strong>{row.name}</strong></td>
                          <td>{money(row.amountMinor / 100, currency)}</td>
                          <td>{new Date(row.expenseAt ?? row.createdAt).toLocaleDateString()}</td>
                          <td>{row.createdByEmail ?? 'This device'}</td>
                          <td>{row.syncStatus === 'Pending Sync' ? 'Pending sync' : 'Recorded'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="empty">
                  <Wallet />
                  <b>No Opening Cash recorded</b>
                  <span>Click Add Opening Cash to record the money carried forward.</span>
                </div>
              )}

              {openingCashRecords.length > 0 && (
                <div className="space-y-3 md:hidden">
                  {openingCashRecords.map((row) => (
                    <article key={row.id} className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
                      <div className="flex justify-between gap-3">
                        <strong>{row.name}</strong>
                        <strong>{money(row.amountMinor / 100, currency)}</strong>
                      </div>
                      <p className="mt-1 text-xs text-slate-500">
                        {new Date(row.expenseAt ?? row.createdAt).toLocaleDateString()}
                        {' · '}{row.createdByEmail ?? 'This device'}
                      </p>
                    </article>
                  ))}
                </div>
              )}
            </div>

            {showOpeningComposer && (
              <div
                className="modal-backdrop"
                onMouseDown={(event) =>
                  event.target === event.currentTarget &&
                  !openingSaving && setShowOpeningComposer(false)
                }
              >
                <section
                  className="modal wide"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="opening-cash-title"
                >
                  <div className="modal-header">
                    <div>
                      <div className="eyebrow">Daily cash record</div>
                      <h2 id="opening-cash-title">Add Opening Cash</h2>
                      <p className="text-sm text-slate-500">
                        Enter the person and amount brought forward for today.
                      </p>
                    </div>
                    <button
                      className="icon-button"
                      type="button"
                      onClick={() => setShowOpeningComposer(false)}
                      disabled={openingSaving}
                      aria-label="Close Opening Cash form"
                    >
                      ×
                    </button>
                  </div>

                  <form
                    onSubmit={(event) => void saveOpeningCash(event)}
                    className="grid gap-4 p-4 sm:grid-cols-2"
                  >
                    <label className="form-field sm:col-span-2">
                      Person's name
                      <input
                        type="text"
                        value={openingName}
                        onChange={(event) => setOpeningName(event.target.value)}
                        placeholder="Enter person's full name"
                        maxLength={120}
                        required
                        disabled={openingSaving}
                      />
                    </label>

                    <label className="form-field sm:col-span-2">
                      Opening Cash amount
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={openingAmount}
                        onChange={(event) => setOpeningAmount(event.target.value)}
                        placeholder="Enter amount"
                        required
                        disabled={openingSaving}
                      />
                    </label>

                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm dark:border-slate-700 dark:bg-slate-900/40 sm:col-span-2">
                      <span className="text-xs text-slate-500">Entry date · Automatic</span>
                      <strong className="mt-1 block">
                        {new Date().toLocaleDateString(undefined, {
                          weekday: 'long',
                          day: 'numeric',
                          month: 'long',
                          year: 'numeric',
                        })}
                      </strong>
                    </div>

                    {openingError && (
                      <p className="field-error sm:col-span-2" role="alert">{openingError}</p>
                    )}

                    <div className="modal-actions sm:col-span-2">
                      <button
                        className="secondary-button"
                        type="button"
                        onClick={() => setShowOpeningComposer(false)}
                        disabled={openingSaving}
                      >
                        Cancel
                      </button>
                      <button className="primary-button" type="submit" disabled={openingSaving}>
                        {openingSaving ? 'Saving…' : 'Save Opening Cash'}
                      </button>
                    </div>
                  </form>
                </section>
              </div>
            )}
          </div>
        )}
      </section>

      {showComposer && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) =>
            event.target === event.currentTarget && !saving && setShowComposer(false)
          }
        >
          <section
            className="modal wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby="expense-create-title"
          >
            <div className="modal-header">
              <div>
                <div className="eyebrow">Expense entry</div>
                <h2 id="expense-create-title">Add expense</h2>
                <p className="text-sm text-slate-500">Enter the spending details below</p>
              </div>
              <button
                className="icon-button"
                type="button"
                onClick={() => setShowComposer(false)}
                disabled={saving}
                aria-label="Close expense form"
              >
                ×
              </button>
            </div>
            <form onSubmit={(event) => void save(event)} className="grid gap-4 p-4 sm:grid-cols-2">
              <label className="form-field sm:col-span-2">
                Name
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={120}
                  required
                  placeholder="Person who made the expense"
                />
              </label>
              <label className="form-field sm:col-span-2">
                Description
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={3}
                  maxLength={2000}
                  required
                  placeholder="What was the expense for?"
                />
              </label>
              <label className="form-field sm:col-span-2">
                Amount
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  required
                  placeholder="0.00"
                />
              </label>
              {error && <p className="field-error sm:col-span-2" role="alert">{error}</p>}
              <div className="modal-actions sm:col-span-2">
                <button
                  className="secondary-button"
                  type="button"
                  onClick={() => setShowComposer(false)}
                  disabled={saving}
                >
                  Cancel
                </button>
                <button className="primary-button" type="submit" disabled={saving}>
                  {saving ? 'Saving…' : <><Check /> Save Expense</>}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {selected && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => event.target === event.currentTarget && setSelected(null)}
        >
          <section
            className="modal wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby="expense-detail-title"
          >
            <div className="modal-header">
              <div>
                <div className="eyebrow">Expense detail</div>
                <h2 id="expense-detail-title">{selected.name}</h2>
              </div>
              <button
                className="icon-button"
                type="button"
                onClick={() => setSelected(null)}
                aria-label="Close expense details"
              >
                ×
              </button>
            </div>
            <div className="debt-detail-body modal-scroll-body">
              <dl className="grid gap-4 sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-slate-500">Description</dt>
                  <dd className="mt-1 whitespace-pre-wrap">{selected.description}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Total amount</dt>
                  <dd className="mt-1 font-semibold">
                    {money(selected.amountMinor / 100, currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Date and time</dt>
                  <dd className="mt-1">
                    {new Date(selected.expenseAt ?? selected.createdAt).toLocaleString()}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Recorded by</dt>
                  <dd className="mt-1">
                    {selected.createdByEmail ?? 'This device'}
                    {selected.createdByRole ? ` · ${selected.createdByRole}` : ''}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Expense reference</dt>
                  <dd className="mt-1 break-all">{selected.id}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Synchronization</dt>
                  <dd className="mt-1">{selected.syncStatus ?? 'Server confirmed'}</dd>
                </div>
              </dl>
            </div>
            <div className="modal-actions">
              <button
                className="secondary-button"
                type="button"
                onClick={() => setSelected(null)}
              >
                Close
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
