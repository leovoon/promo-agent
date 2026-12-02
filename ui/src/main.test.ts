import { describe, expect, it } from 'vitest'
import { AsyncData } from 'foldkit'
import { DragAndDrop } from '@foldkit/ui'
import { Exit, HashMap, Option } from 'effect'

const exitOk = <A>(value: A): never => Exit.succeed(value) as never

const exitFail = <E>(error: E): never => Exit.fail(error) as never

import { Model, applyReordered, init, update } from './main'
import { Message } from './message'
import { PromoRow, STATUSES, expiryInfo, kindLabel, nextStatus } from './domain'
import { normalizeRow } from './data'

const row = (overrides: Partial<PromoRow>): PromoRow => ({
  id: 'r1',
  service: 'Test',
  subject: 'Subj',
  deal: 'Deal',
  status: 'new',
  account: 'user1@example.com',
  kind: 'promo_confirm',
  expiry: '',
  url: '',
  proof: '',
  notes: '',
  date: '',
  domain: '',
  email_url: '',
  confidence: 1,
  ...overrides,
})

const baseModel = (): Model => ({
  promos: AsyncData.succeed({
    promos: [row({ id: 'a' }), row({ id: 'b', status: 'live' })],
    count: 2,
  }),
  stats: AsyncData.succeed({
    total: 2,
    statuses: { new: 1, live: 1 },
    accounts: {},
    by_kind: {},
  }),
  q: '',
  maybeStatusFilter: Option.none(),
  maybeAccountFilter: Option.none(),
  patchingIds: HashMap.empty(),
  deletingIds: HashMap.empty(),
  maybeConfirmingDeleteId: Option.none(),
  toastSeq: 0,
  maybeToast: Option.none(),
  addForm: {
    isOpen: false,
    isSubmitting: false,
    service: '',
    deal: '',
    status: '',
    account: '',
    expiry: '',
    url: '',
    notes: '',
    maybeError: Option.none(),
  },
  dragAndDrop: DragAndDrop.init({ id: 'test-board', orientation: 'Vertical' }),
})

const cmds = (next: ReturnType<typeof update>) => next.commands ?? []

const names = (cmds: ReadonlyArray<{ name: string }>): ReadonlyArray<string> =>
  cmds.map(c => c.name)

const promosPayload = (model: Model): ReadonlyArray<PromoRow> => {
  const data = AsyncData.getData(model.promos)
  expect(Option.isSome(data)).toBe(true)
  const res = Option.getOrElse(data, () => ({ promos: [], count: 0 })) as { promos: Array<Record<string, unknown>> }
  return res.promos.map(normalizeRow)
}

describe('domain status cycle', () => {
  it('cycles new → pending → live → blocked → new', () => {
    expect(nextStatus('new')).toBe('pending')
    expect(nextStatus('pending')).toBe('live')
    expect(nextStatus('live')).toBe('blocked')
    expect(nextStatus('blocked')).toBe('new')
    expect(STATUSES).toHaveLength(4)
  })
})

describe('domain kindLabel', () => {
  it('maps known kinds and falls back to prettified raw value', () => {
    expect(kindLabel('promo_confirm')).toBe('Promo')
    expect(kindLabel('credit_granted')).toBe('Credit')
    expect(kindLabel('trial_start')).toBe('Trial')
    expect(kindLabel('expiry_warning')).toBe('Expiry warning')
    expect(kindLabel('receipt')).toBe('Receipt')
    expect(kindLabel('some_new_kind')).toBe('some new kind')
    expect(kindLabel('')).toBe('')
  })
})

describe('domain expiryInfo', () => {
  const NOW = new Date('2026-12-03T00:00:00Z')

  it('classifies empty/invalid as none', () => {
    expect(expiryInfo('', NOW)).toEqual({
      label: '',
      date: '',
      days: null,
      urgency: 'none',
    })
    expect(expiryInfo('not-a-date', NOW).urgency).toBe('none')
    expect(expiryInfo('2026-13-40', NOW).urgency).toBe('none')
  })

  it('classifies overdue (days < 0)', () => {
    const info = expiryInfo('2026-11-30', NOW)
    expect(info.urgency).toBe('overdue')
    expect(info.label).toBe('Expired 3d ago')
    expect(info.days).toBe(-3)
  })

  it('classifies today as soon', () => {
    const info = expiryInfo('2026-12-03', NOW)
    expect(info.urgency).toBe('soon')
    expect(info.label).toBe('Expires today')
  })

  it('classifies <= 30 days as soon', () => {
    const info = expiryInfo('2026-12-20', NOW)
    expect(info.urgency).toBe('soon')
    expect(info.label).toBe('17d left')
  })

  it('classifies > 30 days as ok', () => {
    const info = expiryInfo('2027-02-01', NOW)
    expect(info.urgency).toBe('ok')
    expect(info.label).toBe('in 60d')
    const far = expiryInfo('2027-06-01', NOW)
    expect(far.urgency).toBe('ok')
    expect(far.label).toContain('(180d)')
  })
})

describe('normalizeRow', () => {
  it('defaults null/absent fields', () => {
    const n = normalizeRow({
      id: null,
      service: null,
      status: null,
      account: null,
      email_url: null,
      confidence: null,
    } as never)
    expect(n.id).toBe('')
    expect(n.service).toBe('')
    expect(n.status).toBe('new')
    expect(n.account).toBe('')
    expect(n.email_url).toBe('')
    expect(n.confidence).toBe(0)
  })
})

describe('update', () => {
  it('init issues fetch commands', () => {
    const result = init()
    expect(result.model.q).toBe('')
    expect(result.model.addForm.isOpen).toBe(false)
    expect(result.commands).toHaveLength(2)
  })

  it('ClickedSearch updates the query', () => {
    const next = update(baseModel(), Message.ClickedSearch({ value: 'gemini' }))
    expect(next.model.q).toBe('gemini')
  })

  it('ClickedStatusFilter stores the selected status as Option', () => {
    const next = update(baseModel(), Message.ClickedStatusFilter({ status: Option.some('live') }))
    expect(Option.isSome(next.model.maybeStatusFilter)).toBe(true)
    expect(Option.getOrElse(next.model.maybeStatusFilter, () => '')).toBe('live')
  })

  it('ChangedAccountFilter stores the account as Option', () => {
    const next = update(baseModel(), Message.ChangedAccountFilter({ account: Option.some('user1@example.com') }))
    expect(Option.getOrElse(next.model.maybeAccountFilter, () => '')).toBe('user1@example.com')
  })

  it('ClickedResetFilters clears search, status and account filters', () => {
    const seeded = update(
      baseModel(),
      Message.ClickedStatusFilter({ status: Option.some('live') }),
    ).model
    const next = update(
      update(
        seeded,
        Message.ClickedSearch({ value: 'gemini' }),
      ).model,
      Message.ChangedAccountFilter({ account: Option.some('x@y.com') }),
    )
    const reset = update(next.model, Message.ClickedResetFilters())
    expect(reset.model.q).toBe('')
    expect(Option.isNone(reset.model.maybeStatusFilter)).toBe(true)
    expect(Option.isNone(reset.model.maybeAccountFilter)).toBe(true)
  })

  it('ClickedRefresh turns Success AsyncData into Refreshing', () => {
    const next = update(baseModel(), Message.ClickedRefresh())
    expect(next.model.promos._tag).toBe('Refreshing')
    expect(next.model.stats._tag).toBe('Refreshing')
    expect(names(cmds(next))).toEqual(expect.arrayContaining(['FetchPromos', 'FetchStats']))
  })

  it('ClickedCycleStatus dispatches PatchStatus, marks the row and optimistically updates', () => {
    const next = update(baseModel(), Message.ClickedCycleStatus({ id: 'a', next: 'pending' }))
    expect(names(cmds(next))).toEqual(['PatchStatus'])
    expect(HashMap.has(next.model.patchingIds, 'a')).toBe(true)
    expect(promosPayload(next.model).find(r => r.id === 'a')?.status).toBe('pending')
  })
})

describe('drag-and-drop regressions', () => {
  it('same-column Reordered emits no commands and does not mark patching', () => {
    const next = applyReordered(baseModel(), {
      itemId: 'a',
      fromContainerId: 'new',
      toContainerId: 'new',
    })
    expect(cmds(next)).toHaveLength(0)
    expect(HashMap.has(next.model.patchingIds, 'a')).toBe(false)
  })

  it('cross-column Reordered optimistically updates, marks patching and emits PatchStatus', () => {
    const next = applyReordered(baseModel(), {
      itemId: 'a',
      fromContainerId: 'new',
      toContainerId: 'live',
    })
    expect(names(cmds(next))).toEqual(['PatchStatus'])
    expect(HashMap.has(next.model.patchingIds, 'a')).toBe(true)
    expect(promosPayload(next.model).find(r => r.id === 'a')?.status).toBe('live')
  })
})

describe('delete flow', () => {
  it('RequestedDeletePromo opens the inline confirmation', () => {
    const next = update(baseModel(), Message.RequestedDeletePromo({ id: 'a' }))
    expect(Option.isSome(next.model.maybeConfirmingDeleteId)).toBe(true)
    expect(Option.getOrElse(next.model.maybeConfirmingDeleteId, () => '')).toBe('a')
    expect(cmds(next)).toHaveLength(0)
  })

  it('CancelledDeletePromo clears the inline confirmation', () => {
    const opened = update(baseModel(), Message.RequestedDeletePromo({ id: 'a' })).model
    const next = update(opened, Message.CancelledDeletePromo())
    expect(Option.isNone(next.model.maybeConfirmingDeleteId)).toBe(true)
  })

  it('ConfirmedDeletePromo clears confirmation, marks deleting and emits DeletePromo', () => {
    const opened = update(baseModel(), Message.RequestedDeletePromo({ id: 'a' })).model
    const next = update(opened, Message.ConfirmedDeletePromo({ id: 'a', service: 'Test' }))
    expect(Option.isNone(next.model.maybeConfirmingDeleteId)).toBe(true)
    expect(HashMap.has(next.model.deletingIds, 'a')).toBe(true)
    expect(names(cmds(next))).toEqual(['DeletePromo'])
  })

  it('SettledDeletePromo success removes the row, fires toast and refetches', () => {
    const confirmed = update(
      baseModel(),
      Message.ConfirmedDeletePromo({ id: 'a', service: 'Test' }),
    ).model
    const next = update(
      confirmed,
      { _tag: 'SettledDeletePromo', id: 'a', service: 'Test', result: exitOk({ ok: true }) } as never,
    )
    expect(HashMap.has(next.model.deletingIds, 'a')).toBe(false)
    expect(promosPayload(next.model).map(r => r.id)).toEqual(['b'])
    expect(Option.isSome(next.model.maybeToast)).toBe(true)
    const toast = Option.getOrElse(next.model.maybeToast, () => null)
    expect(toast?.tone).toBe('success')
    expect(names(cmds(next))).toEqual(
      expect.arrayContaining(['FetchPromos', 'FetchStats', 'AutoDismissToast']),
    )
  })

  it('SettledDeletePromo failure keeps the row and shows an error toast', () => {
    const confirmed = update(
      baseModel(),
      Message.ConfirmedDeletePromo({ id: 'a', service: 'Test' }),
    ).model
    const next = update(
      confirmed,
      { _tag: 'SettledDeletePromo', id: 'a', service: 'Test', result: exitFail('boom') } as never,
    )
    expect(HashMap.has(next.model.deletingIds, 'a')).toBe(false)
    expect(promosPayload(next.model).map(r => r.id)).toEqual(['a', 'b'])
    const toast = Option.getOrElse(next.model.maybeToast, () => null)
    expect(toast?.tone).toBe('error')
    expect(toast?.text).toContain('Delete failed')
  })
})

describe('patch flow', () => {
  it('SettledPatchStatus success clears patching, fires toast and refetches', () => {
    const withPatch = update(baseModel(), Message.ClickedCycleStatus({ id: 'a', next: 'pending' }))
    const settled = update(
      withPatch.model,
      {
        _tag: 'SettledPatchStatus',
        id: 'a',
        service: 'Test',
        next: 'pending',
        result: exitOk({ ok: true }),
      } as never,
    )
    expect(HashMap.has(settled.model.patchingIds, 'a')).toBe(false)
    const toast = Option.getOrElse(settled.model.maybeToast, () => null)
    expect(toast?.tone).toBe('success')
    expect(names(cmds(settled))).toEqual(
      expect.arrayContaining(['FetchPromos', 'FetchStats', 'AutoDismissToast']),
    )
  })

  it('SettledPatchStatus failure clears patching, fires error toast and refetches', () => {
    const withPatch = update(baseModel(), Message.ClickedCycleStatus({ id: 'a', next: 'pending' }))
    const settled = update(
      withPatch.model,
      {
        _tag: 'SettledPatchStatus',
        id: 'a',
        service: 'Test',
        next: 'pending',
        result: exitFail('row not found'),
      } as never,
    )
    expect(HashMap.has(settled.model.patchingIds, 'a')).toBe(false)
    const toast = Option.getOrElse(settled.model.maybeToast, () => null)
    expect(toast?.tone).toBe('error')
    expect(toast?.text).toContain('row not found')
    expect(names(cmds(settled))).toEqual(
      expect.arrayContaining(['FetchPromos', 'FetchStats', 'AutoDismissToast']),
    )
  })
})

describe('toasts', () => {
  it('DismissedToast clears the toast', () => {
    const withToast: Model = {
      ...baseModel(),
      toastSeq: 1,
      maybeToast: Option.some({ id: 1, tone: 'info', text: 'hi' }),
    }
    const next = update(withToast, Message.DismissedToast())
    expect(Option.isNone(next.model.maybeToast)).toBe(true)
  })

  it('ExpiredToast ignores stale ids and clears the matching one', () => {
    const withToast: Model = {
      ...baseModel(),
      toastSeq: 5,
      maybeToast: Option.some({ id: 5, tone: 'info', text: 'hi' }),
    }
    const stale = update(withToast, Message.ExpiredToast({ id: 4 }))
    expect(Option.isSome(stale.model.maybeToast)).toBe(true)

    const matching = update(withToast, Message.ExpiredToast({ id: 5 }))
    expect(Option.isNone(matching.model.maybeToast)).toBe(true)
  })
})

describe('quick-add form', () => {
  it('SubmittedAddForm validates empty service', () => {
    const next = update(baseModel(), Message.SubmittedAddForm())
    expect(cmds(next)).toHaveLength(0)
    const err = Option.getOrElse(next.model.addForm.maybeError, () => '')
    expect(err).toContain('Service name is required.')
  })

  it('SubmittedAddForm dispatches CreatePromo when valid', () => {
    const seeded = update(baseModel(), Message.UpdatedAddField({ field: 'service', value: 'NeoHeberg' })).model
    const next = update(seeded, Message.SubmittedAddForm())
    expect(next.model.addForm.isSubmitting).toBe(true)
    expect(names(cmds(next))).toEqual(['CreatePromo'])
  })

  it('SettledCreatePromo success closes the form and refetches', () => {
    const submitted = update(
      baseModel(),
      Message.UpdatedAddField({ field: 'service', value: 'NeoHeberg' }),
    ).model
    const next = update(
      submitted,
      { _tag: 'SettledCreatePromo', service: 'NeoHeberg', result: exitOk({ ok: true }) } as never,
    )
    expect(next.model.addForm.isOpen).toBe(false)
    expect(next.model.addForm.isSubmitting).toBe(false)
    expect(next.model.addForm.service).toBe('')
    expect(names(cmds(next))).toEqual(
      expect.arrayContaining(['FetchPromos', 'FetchStats', 'AutoDismissToast']),
    )
  })

  it('SettledCreatePromo failure surfaces the error and re-enables submit', () => {
    const submitted = update(
      baseModel(),
      Message.UpdatedAddField({ field: 'service', value: 'NeoHeberg' }),
    ).model
    const next = update(
      submitted,
      { _tag: 'SettledCreatePromo', service: 'NeoHeberg', result: exitFail('boom') } as never,
    )
    expect(next.model.addForm.isSubmitting).toBe(false)
    const err = Option.getOrElse(next.model.addForm.maybeError, () => '')
    expect(err).toBe('boom')
  })
})

describe('fetch settle', () => {
  it('SettledFetchPromos lands rows in AsyncData', () => {
    const payload = { promos: [row({})], count: 1 }
    const next = update(
      baseModel(),
      { _tag: 'SettledFetchPromos', result: exitOk(payload) } as never,
    )
    expect(AsyncData.isSuccess(next.model.promos)).toBe(true)
  })
})
