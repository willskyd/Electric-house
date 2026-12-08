'use client'

import { useCallback, useEffect, useState } from 'react'
import { UserPlus, Users, RefreshCw, KeyRound, Trash2, X } from 'lucide-react'

type StaffUser = {
  id: string
  fullName: string
  email: string
  role: 'manager' | 'salesperson'
  status: string
  createdAt: string
}

export function UserManagementSection() {
  const [users, setUsers] = useState<StaffUser[]>([])
  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [role, setRole] = useState<'manager' | 'salesperson'>('salesperson')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [resettingUserId, setResettingUserId] = useState<string | null>(null)
  const [newPassword, setNewPassword] = useState('')
  const [busyUserId, setBusyUserId] = useState<string | null>(null)

  const loadUsers = useCallback(async () => {
    setLoading(true)
    setError('')

    try {
      const response = await fetch('/api/admin/users', {
        cache: 'no-store',
        credentials: 'same-origin',
      })
      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.message || 'Could not load staff accounts')
      }

      setUsers(Array.isArray(data.users) ? data.users : [])
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load staff accounts')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadUsers()
  }, [loadUsers])

  const createUser = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (saving) return

    setSaving(true)
    setError('')
    setNotice('')

    try {
      const response = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ fullName, email, password, role }),
      })
      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.message || 'Could not create account')
      }

      setFullName('')
      setEmail('')
      setPassword('')
      setRole('salesperson')
      setNotice('Staff account created successfully.')
      await loadUsers()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create account')
    } finally {
      setSaving(false)
    }
  }

  const resetStaffPassword = async (
    event: React.FormEvent<HTMLFormElement>,
    userId: string,
  ) => {
    event.preventDefault()
    if (busyUserId) return

    setBusyUserId(userId)
    setError('')
    setNotice('')

    try {
      const response = await fetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ password: newPassword }),
      })
      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.message || 'Could not reset staff password')
      }

      setNewPassword('')
      setResettingUserId(null)
      setNotice(data.message || 'Staff password reset successfully.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reset staff password')
    } finally {
      setBusyUserId(null)
    }
  }

  const deleteStaffAccount = async (user: StaffUser) => {
    if (busyUserId) return

    const confirmed = window.confirm(
      `Delete ${user.fullName}'s staff account? Their historical sales and business records will remain.`,
    )
    if (!confirmed) return

    setBusyUserId(user.id)
    setError('')
    setNotice('')

    try {
      const response = await fetch(`/api/admin/users/${encodeURIComponent(user.id)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      })
      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.message || 'Could not delete staff account')
      }

      setUsers((current) => current.filter((item) => item.id !== user.id))
      if (resettingUserId === user.id) {
        setResettingUserId(null)
        setNewPassword('')
      }
      setNotice(data.message || 'Staff account deleted successfully.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete staff account')
    } finally {
      setBusyUserId(null)
    }
  }

  return (
    <div className="mb-20 grid gap-6 lg:grid-cols-[minmax(280px,0.85fr)_minmax(0,1.4fr)]">
      <section className="rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-5 text-[var(--fg)] shadow-[var(--shadow)] sm:p-6">
        <div className="mb-5 flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--soft)] text-[var(--green)]">
            <UserPlus className="h-5 w-5" />
          </span>
          <div>
            <h2 className="font-semibold text-[var(--fg)]">Create staff account</h2>
            <p className="text-sm text-[var(--muted)]">Give a team member secure access</p>
          </div>
        </div>

        <form onSubmit={createUser} className="space-y-4">
          <label className="block text-sm font-medium text-[var(--muted)]">
            Full name
            <input
              required
              maxLength={120}
              value={fullName}
              onChange={(event) => setFullName(event.target.value)}
              placeholder="Enter full name"
              className="mt-1.5 w-full rounded-xl border border-[var(--line)] bg-[var(--panel)] px-3 py-2.5 font-normal outline-none focus:border-green-600 focus:ring-2 focus:ring-green-600/15 dark:border-[var(--line)]"
            />
          </label>

          <label className="block text-sm font-medium text-[var(--muted)]">
            Email address
            <input
              required
              type="email"
              maxLength={254}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="name@example.com"
              className="mt-1.5 w-full rounded-xl border border-[var(--line)] bg-[var(--panel)] px-3 py-2.5 font-normal outline-none focus:border-green-600 focus:ring-2 focus:ring-green-600/15 dark:border-[var(--line)]"
            />
          </label>

          <label className="block text-sm font-medium text-[var(--muted)]">
            Temporary password
            <input
              required
              type="password"
              minLength={8}
              maxLength={128}
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="At least 8 characters"
              className="mt-1.5 w-full rounded-xl border border-[var(--line)] bg-[var(--panel)] px-3 py-2.5 font-normal outline-none focus:border-green-600 focus:ring-2 focus:ring-green-600/15 dark:border-[var(--line)]"
            />
            <span className="mt-1 block text-xs font-normal text-[var(--muted)]">The staff member can use this password to sign in.</span>
          </label>

          <label className="block text-sm font-medium text-[var(--muted)]">
            Account role
            <select
              value={role}
              onChange={(event) => setRole(event.target.value as 'manager' | 'salesperson')}
              className="mt-1.5 w-full rounded-xl border border-[var(--line)] bg-[var(--panel)] px-3 py-2.5 font-normal outline-none focus:border-green-600 dark:border-[var(--line)] dark:bg-[var(--panel)]"
            >
              <option value="salesperson">Salesperson</option>
              <option value="manager">Manager</option>
            </select>
          </label>

          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
          {notice && <p role="status" className="text-sm text-[var(--green)]">{notice}</p>}

          <button
            type="submit"
            disabled={saving}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--green)] px-4 py-3 text-sm font-semibold text-white transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <UserPlus className="h-4 w-4" />
            {saving ? 'Creating account...' : 'Create account'}
          </button>
        </form>
      </section>

      <section className="min-w-0 rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-5 text-[var(--fg)] shadow-[var(--shadow)] sm:p-6">
        <div className="mb-5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--soft)] text-[var(--green)]">
              <Users className="h-5 w-5" />
            </span>
            <div>
              <h2 className="font-semibold text-[var(--fg)]">Team accounts</h2>
              <p className="text-sm text-[var(--muted)]">{users.length} staff account{users.length === 1 ? '' : 's'}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadUsers()}
            disabled={loading}
            aria-label="Refresh staff accounts"
            className="rounded-lg border border-[var(--line)] p-2 text-[var(--muted)] hover:bg-[var(--soft)] disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {loading ? (
          <p className="py-10 text-center text-sm text-[var(--muted)]">Loading team accounts...</p>
        ) : users.length === 0 ? (
          <div className="py-12 text-center">
            <Users className="mx-auto mb-3 h-8 w-8 text-[var(--muted)]" />
            <p className="font-medium text-[var(--muted)]">No staff accounts yet</p>
            <p className="mt-1 text-sm text-[var(--muted)]">New accounts will appear here.</p>
          </div>
        ) : (
          <div className="divide-y divide-[var(--line)]">
            {users.map((user) => (
              <div key={user.id} className="py-4 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--soft)] text-sm font-semibold text-[var(--green)]">
                      {user.fullName.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase()}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate font-medium text-[var(--fg)]">{user.fullName}</p>
                      <p className="truncate text-sm text-[var(--muted)]">{user.email}</p>
                      <p className="mt-1 text-xs text-[var(--muted)]">
                        Added {Number.isNaN(new Date(user.createdAt).getTime()) ? 'date unavailable' : new Date(user.createdAt).toLocaleDateString()}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-[var(--soft)] px-3 py-1 text-xs font-semibold capitalize text-[var(--green)]">
                      {user.role}
                    </span>
                    <span className={`rounded-full px-3 py-1 text-xs font-medium capitalize ${user.status === 'active' ? 'bg-[var(--soft)] text-[var(--green)]' : 'bg-[var(--line)] text-[var(--muted)]'}`}>
                      {user.status}
                    </span>
                    <button
                      type="button"
                      disabled={Boolean(busyUserId)}
                      onClick={() => {
                        setError('')
                        setNotice('')
                        setNewPassword('')
                        setResettingUserId((current) => current === user.id ? null : user.id)
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--line)] px-3 py-2 text-xs font-semibold text-[var(--fg)] hover:bg-[var(--soft)] disabled:opacity-50"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      Reset password
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busyUserId)}
                      onClick={() => void deleteStaffAccount(user)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 px-3 py-2 text-xs font-semibold text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-red-900"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {busyUserId === user.id ? 'Deleting...' : 'Delete'}
                    </button>
                  </div>
                </div>

                {resettingUserId === user.id && (
                  <form
                    onSubmit={(event) => void resetStaffPassword(event, user.id)}
                    className="mt-4 flex flex-wrap items-end gap-2 rounded-xl border border-[var(--line)] bg-[var(--soft)] p-3"
                  >
                    <label className="min-w-[180px] flex-1 text-xs font-medium text-[var(--muted)]">
                      New password
                      <input
                        required
                        type="password"
                        minLength={8}
                        maxLength={128}
                        autoComplete="new-password"
                        value={newPassword}
                        onChange={(event) => setNewPassword(event.target.value)}
                        placeholder="At least 8 characters"
                        className="mt-1.5 w-full rounded-lg border border-[var(--line)] bg-[var(--panel)] px-3 py-2.5 text-sm font-normal text-[var(--fg)] outline-none focus:border-green-600"
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={Boolean(busyUserId) || newPassword.length < 8}
                      className="rounded-lg bg-[var(--green)] px-4 py-2.5 text-xs font-semibold text-white disabled:opacity-50"
                    >
                      {busyUserId === user.id ? 'Saving...' : 'Save password'}
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busyUserId)}
                      onClick={() => {
                        setResettingUserId(null)
                        setNewPassword('')
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] px-3 py-2.5 text-xs font-semibold text-[var(--muted)] disabled:opacity-50"
                    >
                      <X className="h-3.5 w-3.5" />
                      Cancel
                    </button>
                  </form>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
