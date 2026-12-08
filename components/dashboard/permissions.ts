import type { Section } from './types'

export type AppRole = 'admin' | 'manager' | 'salesperson'

const sectionsByRole: Record<AppRole, Section[]> = {
  admin: [
    'Overview', 'Stocks', 'New Stocks', 'Expenses', 'Store', 'Transfers',
    'Debt', 'Paid', 'Pending', 'Returns', 'Sync Center',
    'Settings', 'Team members', 'Inbox', 'POS',
  ],
  manager: [
    'Overview', 'Stocks', 'New Stocks', 'Expenses', 'Store', 'Transfers',
    'Debt', 'Paid', 'Pending', 'Returns', 'Sync Center',
    'Settings', 'Inbox', 'POS',
  ],
  salesperson: [
    'Overview', 'Stocks', 'New Stocks', 'Expenses', 'Store', 'Transfers',
    'Debt', 'Paid', 'Pending', 'Returns', 'Sync Center',
    'Settings', 'Inbox', 'POS',
  ],
}

export function canAccessSection(
  role: AppRole | null | undefined,
  section: Section,
): boolean {
  return Boolean(role && sectionsByRole[role].includes(section))
}
