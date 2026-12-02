// Domain: promo-ledger entities and pure operations (leaf layer).
export interface PromoRow {
  id: string
  service: string
  subject: string
  deal: string
  status: string
  account: string
  kind: string
  expiry: string
  url: string
  proof: string
  notes: string
  date: string
  domain: string
  email_url: string
  confidence: number
}

export const STATUSES = ['new', 'pending', 'live', 'blocked'] as const
export type Status = (typeof STATUSES)[number]

const NEXT_STATUS: Record<Status, Status> = {
  new: 'pending',
  pending: 'live',
  live: 'blocked',
  blocked: 'new',
}

export const nextStatus = (status: string): string =>
  NEXT_STATUS[status as Status] ?? 'new'

export const statusLabel = (status: string): string =>
  status ? status.charAt(0).toUpperCase() + status.slice(1) : ''

// --- kind labels -----------------------------------------------------------

const KIND_LABELS: Record<string, string> = {
  promo_confirm: 'Promo',
  credit_granted: 'Credit',
  trial_start: 'Trial',
  expiry_warning: 'Expiry warning',
  receipt: 'Receipt',
  other: 'Other',
}

export const kindLabel = (kind: string): string =>
  KIND_LABELS[kind] ?? (kind ? kind.replace(/_/g, ' ') : '')

// --- expiry urgency --------------------------------------------------------

export type ExpiryUrgency = 'overdue' | 'soon' | 'ok' | 'none'

export interface ExpiryInfo {
  label: string // e.g., "Expired 3d ago", "Expires today", "14d left", "2027-01-21"
  date: string // normalized YYYY-MM-DD
  days: number | null
  urgency: ExpiryUrgency
}

const UTC_DAY = 86_400_000

const toUtcMidnight = (date: Date): number =>
  Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())

const parseIsoDate = (value: string): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const d = new Date(Date.UTC(year, month - 1, day))
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null
  }
  return d.getTime()
}

export const expiryInfo = (value: string, now: Date = new Date()): ExpiryInfo => {
  const target = parseIsoDate(value)
  if (target === null) {
    return { label: '', date: '', days: null, urgency: 'none' }
  }
  const today = toUtcMidnight(now)
  const days = Math.round((target - today) / UTC_DAY)
  const date = value
  if (days < 0) {
    return { label: `Expired ${-days}d ago`, date, days, urgency: 'overdue' }
  }
  if (days === 0) {
    return { label: 'Expires today', date, days, urgency: 'soon' }
  }
  if (days <= 30) {
    return { label: `${days}d left`, date, days, urgency: 'soon' }
  }
  if (days <= 90) {
    return { label: `in ${days}d`, date, days, urgency: 'ok' }
  }
  return { label: `${date} (${days}d)`, date, days, urgency: 'ok' }
}
