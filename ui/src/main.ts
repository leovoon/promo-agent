import { Array, HashMap, Option, Result, Schema } from 'effect'
import { AsyncData, Runtime, Subscription, Update } from 'foldkit'
import { Document, Html, HtmlBuilder } from 'foldkit/html'
import { modifyFields } from 'foldkit/struct'
import { Button, DragAndDrop, Input } from '@foldkit/ui'

import {
  AutoDismissToast,
  CreatePromo,
  DeletePromo,
  FetchPromos,
  FetchStats,
  PatchStatus,
} from './command'
import {
  PromoRow,
  STATUSES,
  expiryInfo,
  kindLabel,
  nextStatus,
  statusLabel,
} from './domain'
import { Message } from './message'
import { PromosResponse, StatsResponse, normalizeRow } from './data'

// MODEL

export const PromosData = AsyncData.Schema(Schema.Any, Schema.String)
export const StatsData = AsyncData.Schema(Schema.Any, Schema.String)
export type PromosPayload = typeof PromosData.schema.Type

export const ToastSchema = Schema.Struct({
  id: Schema.Number,
  tone: Schema.Literals(['success', 'error', 'info']),
  text: Schema.String,
})

const AddFormSchema = Schema.Struct({
  isOpen: Schema.Boolean,
  isSubmitting: Schema.Boolean,
  service: Schema.String,
  deal: Schema.String,
  status: Schema.String,
  account: Schema.String,
  expiry: Schema.String,
  url: Schema.String,
  notes: Schema.String,
  maybeError: Schema.Option(Schema.String),
})
type AddForm = typeof AddFormSchema.Type

const emptyAddForm = (): AddForm => ({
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
})

export const Model = Schema.Struct({
  promos: PromosData.schema,
  stats: StatsData.schema,
  q: Schema.String,
  maybeStatusFilter: Schema.Option(Schema.String),
  maybeAccountFilter: Schema.Option(Schema.String),
  patchingIds: Schema.HashMap(Schema.String, Schema.Boolean),
  deletingIds: Schema.HashMap(Schema.String, Schema.Boolean),
  maybeConfirmingDeleteId: Schema.Option(Schema.String),
  toastSeq: Schema.Number,
  maybeToast: Schema.Option(ToastSchema),
  addForm: AddFormSchema,
  dragAndDrop: DragAndDrop.Model,
})
export type Model = typeof Model.Type

// UPDATE

type UpdateReturn = Update.Return<Model, Message>

// --- helpers ---------------------------------------------------------------

const toRefreshing = <A>(ad: AsyncData.AsyncData<A, string>): AsyncData.AsyncData<A, string> => {
  if (ad._tag === 'Success' || ad._tag === 'Stale') {
    return AsyncData.Refreshing({ data: ad.data })
  }
  return ad
}

const updatePromosPayload = (
  ad: PromosPayload,
  fn: (data: PromosResponse) => PromosResponse,
): PromosPayload => {
  if (
    ad._tag === 'Success' ||
    ad._tag === 'Refreshing' ||
    ad._tag === 'Stale'
  ) {
    return { ...ad, data: fn(ad.data as unknown as PromosResponse) } as PromosPayload
  }
  return ad
}

const getPromosData = (model: Model): PromosResponse | null => {
  const data = AsyncData.getData(model.promos)
  return Option.isSome(data) ? (data.value as unknown as PromosResponse) : null
}

const findRow = (model: Model, id: string): PromoRow | null => {
  const res = getPromosData(model)
  if (res === null) return null
  return Option.getOrElse(
    Array.findFirst(res.promos.map(normalizeRow), row => row.id === id),
    () => null,
  )
}

const setToast = (
  model: Model,
  tone: 'success' | 'error' | 'info',
  text: string,
): { model: Model; id: number } => {
  const id = model.toastSeq + 1
  return {
    model: modifyFields(model, {
      toastSeq: () => id,
      maybeToast: () => Option.some({ id, tone, text }),
    }),
    id,
  }
}

const optimisticSetStatus = (
  res: PromosResponse,
  id: string,
  status: string,
): PromosResponse => ({
  ...res,
  promos: res.promos.map(r => (r.id === id ? { ...r, status } : r)),
})

const optimisticRemove = (res: PromosResponse, id: string): PromosResponse => ({
  ...res,
  promos: res.promos.filter(r => r.id !== id),
})

// Extract a readable message from any Effect Result/Failure shape (modern Exit
// carries `cause`, older shapes carry `failure` directly).
const failureText = (result: Result.Result<unknown, string>): string => {
  const anyResult = result as unknown as {
    cause?: {
      _tag?: string
      error?: unknown
      failure?: unknown
      errors?: ReadonlyArray<unknown>
      defect?: unknown
    }
    failure?: unknown
  }
  const cause = anyResult.cause as
    | {
        _tag?: string
        error?: unknown
        failure?: unknown
        errors?: ReadonlyArray<unknown>
        defect?: unknown
        reasons?: ReadonlyArray<{ _tag?: string; error?: unknown; failure?: unknown; defect?: unknown }>
      }
    | undefined
  if (cause !== undefined) {
    if (cause._tag === 'Fail') {
      return String(cause.error ?? cause.failure ?? 'Request failed')
    }
    if (cause.reasons !== undefined) {
      for (const reason of cause.reasons) {
        if (reason._tag === 'Fail') {
          return String(reason.error ?? reason.failure ?? 'Request failed')
        }
        if ('defect' in reason) return String(reason.defect)
      }
    }
    if (cause.errors !== undefined && cause.errors.length > 0) {
      return String(cause.errors[0])
    }
    if ('defect' in cause) return String(cause.defect)
  }
  if (anyResult.failure !== undefined) return String(anyResult.failure)
  return 'Request failed'
}

export const applyReordered = (
  model: Model,
  input: { itemId: string; fromContainerId: string; toContainerId: string },
): UpdateReturn => {
  if (input.fromContainerId === input.toContainerId) {
    return { model }
  }

  const row = findRow(model, input.itemId)
  const service = row?.service ?? ''

  return {
    model: modifyFields(model, {
      patchingIds: HashMap.set(input.itemId, true),
      maybeConfirmingDeleteId: () => Option.none(),
      promos: () =>
        updatePromosPayload(model.promos, res =>
          optimisticSetStatus(res, input.itemId, input.toContainerId),
        ),
    }),
    commands: [PatchStatus({ id: input.itemId, service, next: input.toContainerId })],
  }
}

const foldDragAndDropOutMessage = DragAndDrop.OutMessage.match<
  Update.Step<Model, Message>
>({
  Reordered: ({ itemId, fromContainerId, toContainerId }) => model =>
    applyReordered(model, { itemId, fromContainerId, toContainerId }),
  Cancelled: () => model => ({ model }),
})

const foldDragAndDrop = Update.foldChild({
  update: DragAndDrop.update,
  read: (model: Model) => Option.some(model.dragAndDrop),
  write: (model, nextDragAndDrop) =>
    modifyFields(model, { dragAndDrop: () => nextDragAndDrop }),
  toParentMessage: message => Message.GotDragAndDropMessage({ message }),
  foldOutMessage: foldDragAndDropOutMessage,
})

export const update = (model: Model, message: Message): UpdateReturn =>
  Message.match<UpdateReturn>(message, {
    SettledFetchPromos: ({ result }) => ({
      model: modifyFields(model, {
        promos: AsyncData.settle(result),
      }),
    }),

    SettledFetchStats: ({ result }) => ({
      model: modifyFields(model, {
        stats: AsyncData.settle(result),
      }),
    }),

    ClickedRefresh: () => ({
      model: modifyFields(model, {
        promos: () => toRefreshing(model.promos),
        stats: () => toRefreshing(model.stats),
      }),
      commands: [FetchPromos(), FetchStats()],
    }),

    ClickedSearch: ({ value }) => ({
      model: modifyFields(model, { q: () => value }),
    }),

    ClickedStatusFilter: ({ status }) => ({
      model: modifyFields(model, { maybeStatusFilter: () => status }),
    }),

    ChangedAccountFilter: ({ account }) => ({
      model: modifyFields(model, { maybeAccountFilter: () => account }),
    }),

    ClickedResetFilters: () => ({
      model: modifyFields(model, {
        q: () => '',
        maybeStatusFilter: () => Option.none(),
        maybeAccountFilter: () => Option.none(),
      }),
    }),

    ClickedCycleStatus: ({ id, next }) => {
      const row = findRow(model, id)
      const service = row?.service ?? ''
      return {
        model: modifyFields(model, {
          patchingIds: HashMap.set(id, true),
          maybeConfirmingDeleteId: () => Option.none(),
          promos: () =>
            updatePromosPayload(model.promos, res =>
              optimisticSetStatus(res, id, next),
            ),
        }),
        commands: [PatchStatus({ id, service, next })],
      }
    },

    SettledPatchStatus: ({ id, service, next, result }) => {
      const base = modifyFields(model, { patchingIds: HashMap.remove(id) })

      if (Result.isSuccess(result)) {
        const toast = setToast(
          base,
          'success',
          `Moved "${service}" → ${statusLabel(next)}`,
        )
        return {
          model: toast.model,
          commands: [
            FetchPromos(),
            FetchStats(),
            AutoDismissToast({ id: toast.id, durationMs: 2500 }),
          ],
        }
      }

      const toast = setToast(
        base,
        'error',
        `Could not update "${service}": ${failureText(result)}`,
      )
      return {
        model: toast.model,
        commands: [
          FetchPromos(),
          FetchStats(),
          AutoDismissToast({ id: toast.id, durationMs: 5000 }),
        ],
      }
    },

    RequestedDeletePromo: ({ id }) => {
      if (HashMap.has(model.deletingIds, id)) {
        return { model }
      }
      return {
        model: modifyFields(model, {
          maybeConfirmingDeleteId: () => Option.some(id),
        }),
      }
    },

    CancelledDeletePromo: () => ({
      model: modifyFields(model, {
        maybeConfirmingDeleteId: () => Option.none(),
      }),
    }),

    ConfirmedDeletePromo: ({ id, service }) => ({
      model: modifyFields(model, {
        maybeConfirmingDeleteId: () => Option.none(),
        deletingIds: HashMap.set(id, true),
      }),
      commands: [DeletePromo({ id, service })],
    }),

    SettledDeletePromo: ({ id, service, result }) => {
      const base = modifyFields(model, { deletingIds: HashMap.remove(id) })

      if (Result.isSuccess(result)) {
        const removed = modifyFields(base, {
          promos: () =>
            updatePromosPayload(base.promos, res =>
              optimisticRemove(res, id),
            ),
        })
        const toast = setToast(removed, 'success', `Deleted "${service || id}"`)
        return {
          model: toast.model,
          commands: [
            FetchPromos(),
            FetchStats(),
            AutoDismissToast({ id: toast.id, durationMs: 3500 }),
          ],
        }
      }

      const toast = setToast(base, 'error', `Delete failed: ${failureText(result)}`)
      return {
        model: toast.model,
        commands: [
          AutoDismissToast({ id: toast.id, durationMs: 5000 }),
        ],
      }
    },

    DismissedToast: () => ({
      model: modifyFields(model, { maybeToast: () => Option.none() }),
    }),

    ExpiredToast: ({ id }) => ({
      model: Option.exists(model.maybeToast, t => t.id === id)
        ? modifyFields(model, { maybeToast: () => Option.none() })
        : model,
    }),

    ToggledAddForm: () => ({
      model: modifyFields(model, {
        addForm: () => ({
          ...model.addForm,
          isOpen: !model.addForm.isOpen,
          maybeError: Option.none(),
        }),
      }),
    }),

    UpdatedAddField: ({ field, value }) => ({
      model: modifyFields(model, {
        addForm: () => ({ ...model.addForm, [field]: value }),
      }),
    }),

    SubmittedAddForm: () => {
      const service = model.addForm.service.trim()
      if (service === '') {
        return {
          model: modifyFields(model, {
            addForm: () => ({
              ...model.addForm,
              maybeError: Option.some('Service name is required.'),
            }),
          }),
        }
      }
      return {
        model: modifyFields(model, {
          addForm: () => ({
            ...model.addForm,
            isSubmitting: true,
            maybeError: Option.none(),
          }),
        }),
        commands: [
          CreatePromo({
            service,
            deal: model.addForm.deal,
            status: model.addForm.status,
            account: model.addForm.account,
            expiry: model.addForm.expiry,
            url: model.addForm.url,
            notes: model.addForm.notes,
          }),
        ],
      }
    },

    SettledCreatePromo: ({ service, result }) => {
      if (Result.isSuccess(result)) {
        const base = modifyFields(model, { addForm: () => emptyAddForm() })
        const toast = setToast(base, 'success', `Added "${service}"`)
        return {
          model: toast.model,
          commands: [
            FetchPromos(),
            FetchStats(),
            AutoDismissToast({ id: toast.id, durationMs: 3500 }),
          ],
        }
      }

      return {
        model: modifyFields(model, {
          addForm: () => ({
            ...model.addForm,
            isSubmitting: false,
            maybeError: Option.some(failureText(result)),
          }),
        }),
      }
    },

    GotDragAndDropMessage: ({ message }) => foldDragAndDrop(model, message),
  })

// INIT

export const init: Runtime.ApplicationInit<Model, Message> = () => ({
  model: {
    promos: PromosData.Loading(),
    stats: StatsData.Loading(),
    q: '',
    maybeStatusFilter: Option.none(),
    maybeAccountFilter: Option.none(),
    patchingIds: HashMap.empty(),
    deletingIds: HashMap.empty(),
    maybeConfirmingDeleteId: Option.none(),
    toastSeq: 0,
    maybeToast: Option.none(),
    addForm: emptyAddForm(),
    dragAndDrop: DragAndDrop.init({ id: 'promo-kanban', orientation: 'Vertical' }),
  },
  commands: [FetchPromos(), FetchStats()],
})

export const subscriptions = Subscription.lift({
  dragPointer: DragAndDrop.subscriptions.documentPointer,
  dragEscape: DragAndDrop.subscriptions.documentEscape,
  dragKeyboard: DragAndDrop.subscriptions.documentKeyboard,
  autoScroll: DragAndDrop.subscriptions.autoScroll,
})<Model, Message>({
  read: model => Option.some(model.dragAndDrop),
  toParentMessage: message => Message.GotDragAndDropMessage({ message }),
})

// VIEW

const filterRows = (
  rows: ReadonlyArray<PromoRow>,
  q: string,
  maybeStatusFilter: Option.Option<string>,
  maybeAccountFilter: Option.Option<string>,
): ReadonlyArray<PromoRow> => {
  const query = q.trim().toLowerCase()
  const filterStatus = Option.getOrElse(maybeStatusFilter, () => '')
  const filterAccount = Option.getOrElse(maybeAccountFilter, () => '')

  return Array.filter(rows, row => {
    if (filterStatus !== '' && row.status !== filterStatus) return false
    if (filterAccount !== '' && row.account !== filterAccount) return false
    if (query === '') return true

    const haystack =
      `${row.service} ${row.subject} ${row.deal} ${row.account} ${row.domain}`.toLowerCase()
    return haystack.includes(query)
  })
}

const groupByStatus = (
  rows: ReadonlyArray<PromoRow>,
): ReadonlyArray<{ status: string; rows: ReadonlyArray<PromoRow> }> =>
  STATUSES.map(status => ({
    status,
    rows: Array.filter(rows, row => row.status === status),
  }))

const repeat = <A>(n: number, f: (i: number) => A): ReadonlyArray<A> =>
  globalThis.Array.from({ length: n }, (_, i) => f(i))

const nextAction = (
  rows: ReadonlyArray<PromoRow>,
): PromoRow | null => {
  const actionable = Array.filter(
    rows,
    row => row.status === 'live' || row.status === 'pending',
  )
  const withExpiry = Array.filter(actionable, row => row.expiry !== '').sort(
    (a, b) => a.expiry.localeCompare(b.expiry),
  )
  return withExpiry[0] ?? actionable[0] ?? null
}

const accountOptions = (
  rows: ReadonlyArray<PromoRow>,
): ReadonlyArray<string> => {
  const accounts = new Set<string>()
  for (const row of rows) {
    if (row.account !== '') accounts.add(row.account)
  }
  return [...accounts].sort((a, b) => a.localeCompare(b))
}

const pick = (value: string): string =>
  value === '' || value === null ? '—' : value

export const view = (model: Model, h: HtmlBuilder<Message>): Document => ({
  title: 'Promo Ledger',
  body: h.div(
    [h.Class('page')],
    [
      headerView(model, h),
      ...(model.addForm.isOpen ? [addFormView(model, h)] : []),
      statsView(model, h),
      controlsView(model, h),
      listView(model, h),
      toastView(model, h),
      h.footer(
        [h.Class('footer-note')],
        ['Built with Foldkit — Model-as-truth, Elm architecture.'],
      ),
    ],
  ),
})

const headerView = (model: Model, h: HtmlBuilder<Message>): Html => {
  const busy = AsyncData.isPending(model.promos) || AsyncData.isPending(model.stats)

  return h.header([h.Class('header')], [
    h.div([h.Class('title')], [
      h.h1([], ['Promo Ledger']),
      h.p([], ['Free plans & promos my agent found — triaged, logged, and never forgotten.']),
    ]),
    h.div([h.Class('header-actions')], [
      Button.view(
        {
          onClick: Message.ToggledAddForm(),
          toView: attributes =>
            h.button(
              [
                ...attributes.button,
                h.Class(`btn primary${model.addForm.isOpen ? ' active' : ''}`),
              ],
              [model.addForm.isOpen ? 'Close' : '+ Add offer'],
            ),
        },
        h,
      ),
      Button.view(
        {
          onClick: Message.ClickedRefresh(),
          isDisabled: busy,
          toView: attributes =>
            h.button(
              [...attributes.button, h.Class('btn')],
              [busy ? 'Refreshing…' : 'Refresh'],
            ),
        },
        h,
      ),
    ]),
  ])
}

const inputField = (
  field: 'service' | 'deal' | 'status' | 'account' | 'expiry' | 'url' | 'notes',
  placeholder: string | undefined,
  type: string,
  model: Model,
  h: HtmlBuilder<Message>,
): Html =>
  h.input([
    h.Class('search'),
    h.Value(model.addForm[field]),
    h.Type(type),
    ...(placeholder !== undefined ? [h.Placeholder(placeholder)] : []),
    h.OnInput(value => Message.UpdatedAddField({ field, value })),
  ])

const addFormView = (model: Model, h: HtmlBuilder<Message>): Html =>
  h.form(
    [h.Class('add-form'), h.OnSubmit(Message.SubmittedAddForm())],
    [
      h.div([h.Class('add-form-row')], [
        h.label([h.Class('add-field')], [
          h.span([h.Class('add-label')], ['Service *']),
          inputField('service', 'e.g. Acme Cloud', 'text', model, h),
        ]),
        h.label([h.Class('add-field')], [
          h.span([h.Class('add-label')], ['Deal']),
          inputField('deal', '$50 credit, no card', 'text', model, h),
        ]),
        h.label([h.Class('add-field')], [
          h.span([h.Class('add-label')], ['Status']),
          h.select(
            [h.Class('select'), h.OnChange(value => Message.UpdatedAddField({ field: 'status', value }))],
            [
              h.option([h.Value(''), h.Selected(model.addForm.status === '')], ['new']),
              ...STATUSES.map(status =>
                h.option(
                  [h.Value(status), h.Selected(model.addForm.status === status)],
                  [status],
                ),
              ),
            ],
          ),
        ]),
        h.label([h.Class('add-field')], [
          h.span([h.Class('add-label')], ['Account']),
          inputField('account', 'user@example.com', 'email', model, h),
        ]),
        h.label([h.Class('add-field')], [
          h.span([h.Class('add-label')], ['Expiry']),
          inputField('expiry', undefined, 'date', model, h),
        ]),
        h.label([h.Class('add-field')], [
          h.span([h.Class('add-label')], ['URL']),
          inputField('url', 'https://…', 'url', model, h),
        ]),
        h.label([h.Class('add-field add-field-wide')], [
          h.span([h.Class('add-label')], ['Notes']),
          inputField('notes', 'Optional notes', 'text', model, h),
        ]),
      ]),
      Option.match(model.addForm.maybeError, {
        onNone: () => h.empty,
        onSome: error => h.div([h.Class('form-error')], [error]),
      }),
      h.div([h.Class('add-form-actions')], [
        Button.view(
          {
            onClick: Message.ToggledAddForm(),
            toView: attributes =>
              h.button([...attributes.button, h.Class('btn ghost')], ['Cancel']),
          },
          h,
        ),
        h.button(
          [
            h.Class('btn primary'),
            h.Type('submit'),
            h.Disabled(model.addForm.isSubmitting),
          ],
          [model.addForm.isSubmitting ? 'Saving…' : 'Save offer'],
        ),
      ]),
    ],
  )

const skeletonStats = (h: HtmlBuilder<Message>): Html =>
  h.div([h.Class('stats')], [
    ...repeat(6, () => h.div([h.Class('stat skeleton-stat')], [])),
  ])

const statsView = (model: Model, h: HtmlBuilder<Message>): Html =>
  AsyncData.matchDataSplitEmpty(model.stats, {
    onIdle: () => skeletonStats(h),
    onLoading: () => skeletonStats(h),
    onFailure: () => h.empty,
    onData: stats => {
      // NOTE: AsyncData models payloads as Any (they tolerate null-bearing rows);
      // narrow to the decoded StatsResponse after settle.
      const s = stats as unknown as StatsResponse
      return h.div([h.Class('stats')], [
        statCard('Total offers', String(s.total ?? 0), h),
        ...STATUSES.map(status =>
          statCard(statusLabel(status), String(s.statuses?.[status] ?? 0), h, status),
        ),
        statCard('Accounts', String(Object.keys(s.accounts ?? {}).length), h),
      ])
    },
  })

const statCard = (
  label: string,
  value: string,
  h: HtmlBuilder<Message>,
  status?: string,
): Html =>
  h.div([h.Class(`stat${status ? ` st-${status}` : ''}`)], [
    h.div([h.Class('label')], [label]),
    h.div([h.Class('value')], [value]),
  ])

const controlsView = (model: Model, h: HtmlBuilder<Message>): Html => {
  const res = getPromosData(model)
  const allRows = res ? res.promos.map(normalizeRow) : []
  const accounts = accountOptions(allRows)
  const filterActive =
    model.q !== '' ||
    Option.isSome(model.maybeStatusFilter) ||
    Option.isSome(model.maybeAccountFilter)
  const shown = filterRows(
    allRows,
    model.q,
    model.maybeStatusFilter,
    model.maybeAccountFilter,
  ).length
  const total = allRows.length

  return h.div([h.Class('controls')], [
    h.div([h.Class('search-wrap')], [
      Input.view(
        {
          id: 'promo-search',
          value: model.q,
          onInput: value => Message.ClickedSearch({ value }),
          placeholder: 'Search service, subject, deal, account…',
          type: 'text',
          toView: attributes =>
            h.input([...attributes.input, h.Class('search')]),
        },
        h,
      ),
      ...(model.q !== ''
        ? [
            Button.view(
              {
                onClick: Message.ClickedSearch({ value: '' }),
                toView: attributes =>
                  h.button(
                    [...attributes.button, h.Class('search-clear'), h.AriaLabel('Clear search')],
                    ['×'],
                  ),
              },
              h,
            ),
          ]
        : []),
    ]),
    h.select(
      [
        h.Class('select'),
        h.OnChange(value =>
          Message.ChangedAccountFilter({
            account: value === '' ? Option.none() : Option.some(value),
          }),
        ),
      ],
      [
        h.option(
          [h.Value(''), h.Selected(Option.isNone(model.maybeAccountFilter))],
          ['All accounts'],
        ),
        ...accounts.map(account =>
          h.option(
            [
              h.Value(account),
              h.Selected(
                Option.getOrElse(model.maybeAccountFilter, () => '') === account,
              ),
            ],
            [account],
          ),
        ),
      ],
    ),
    h.div([h.Class('chips')], [
      chip('All', Option.none(), model, h),
      ...STATUSES.map(status =>
        chip(statusLabel(status), Option.some(status), model, h),
      ),
    ]),
    ...(filterActive
      ? [
          h.div([h.Class('filter-summary')], [
            h.span([], [`Showing ${shown} of ${total}`]),
            Button.view(
              {
                onClick: Message.ClickedResetFilters(),
                toView: attributes =>
                  h.button([...attributes.button, h.Class('mini-btn ghost')], ['Reset filters']),
              },
              h,
            ),
          ]),
        ]
      : []),
  ])
}

const chip = (
  label: string,
  value: Option.Option<string>,
  model: Model,
  h: HtmlBuilder<Message>,
): Html => {
  const active = Option.isSome(value) && Option.isSome(model.maybeStatusFilter)
    ? Option.getOrElse(value, () => '') === Option.getOrElse(model.maybeStatusFilter, () => '')
    : Option.isNone(value) && Option.isNone(model.maybeStatusFilter)

  const count = AsyncData.matchDataSplitEmpty(model.stats, {
    onIdle: () => '',
    onLoading: () => '',
    onFailure: () => '',
    onData: stats => {
      const s = stats as unknown as StatsResponse
      return Option.isNone(value)
        ? String(s.total ?? 0)
        : String(s.statuses?.[Option.getOrElse(value, () => '')] ?? 0)
    },
  })

  return Button.view(
    {
      onClick: Message.ClickedStatusFilter({ status: value }),
      toView: attributes =>
        h.button(
          [
            ...attributes.button,
            h.Class(`chip${active ? ' active' : ''}`),
            h.AriaPressed(active ? 'true' : 'false'),
          ],
          [label, h.span([h.Class('count')], [count])],
        ),
    },
    h,
  )
}

const skeletonBoard = (h: HtmlBuilder<Message>): Html =>
  h.div([h.Class('kanban')], [
    h.div([h.Class('board')], [
      ...STATUSES.map(status =>
        h.div([h.Class('column')], [
          h.div([h.Class('column-head')], [
            h.span([h.Class(`dot st-${status}`)], []),
            h.h2([h.Class('column-title')], [statusLabel(status)]),
          ]),
          h.ul([h.Class('cards')], [
            ...repeat(3, () =>
              h.li([h.Class('skeleton-card'), h.AriaHidden(true)], []),
            ),
          ]),
        ]),
      ),
    ]),
  ])

const listView = (model: Model, h: HtmlBuilder<Message>): Html =>
  AsyncData.matchDataSplitEmpty(model.promos, {
    onIdle: () => skeletonBoard(h),
    onLoading: () => skeletonBoard(h),
    onFailure: error => stateBanner(`Failed to load: ${error}`, true, h),
    onData: promos => {
      // NOTE: see statsView — AsyncData payloads are Any; rows are normalized after settle.
      const res = promos as unknown as PromosResponse
      const allRows = res.promos.map(normalizeRow)
      const rows = filterRows(
        allRows,
        model.q,
        model.maybeStatusFilter,
        model.maybeAccountFilter,
      )

      if (allRows.length === 0) {
        return emptyState('No offers logged yet.', 'add', h)
      }

      if (rows.length === 0) {
        return emptyState('No offers match your current filters.', 'reset', h)
      }

      const action = nextAction(rows)
      const dragging = DragAndDrop.isDragging(model.dragAndDrop)
      const draggedId = Option.getOrElse(
        DragAndDrop.maybeDraggedItemId(model.dragAndDrop),
        () => '',
      )
      const draggedRow = findDraggedRow(allRows, draggedId)

      if (Option.isSome(model.maybeStatusFilter)) {
        const status = Option.getOrElse(model.maybeStatusFilter, () => '')
        return h.div([h.Class('kanban')], [
          h.div([h.Class('focused-head')], [
            h.span([h.Class(`dot st-${status}`)], []),
            h.h2([h.Class('focused-title')], [`${statusLabel(status)} (${rows.length})`]),
            Button.view(
              {
                onClick: Message.ClickedStatusFilter({ status: Option.none() }),
                toView: attributes =>
                  h.button([...attributes.button, h.Class('mini-btn ghost')], ['Show all columns']),
              },
              h,
            ),
          ]),
          h.div([h.Class('filtered-grid')], [
            ...rows.map((row, index) =>
              h.keyed('div')(rowKey(row, index), [h.Class('card')], [
                cardBodyContent(row, h, true),
                rowActions(row, model, h, true),
              ]),
            ),
          ]),
        ])
      }

      const columns = groupByStatus(rows)

      return h.div([h.Class('kanban')], [
        ...(action ? [insightView(action, h)] : []),
        h.div([h.Class(`board${dragging ? ' dragging' : ''}`)], [
          ...columns.map(column =>
            columnView(
              column.status,
              column.rows,
              model,
              h,
              dragging,
              draggedId,
              draggedRow,
            ),
          ),
        ]),
        ghostElement(draggedRow, model, h),
      ])
    },
  })

const emptyState = (
  text: string,
  kind: 'add' | 'reset',
  h: HtmlBuilder<Message>,
): Html =>
  h.div([h.Class('empty-state')], [
    h.p([], [text]),
    kind === 'add'
      ? Button.view(
          {
            onClick: Message.ToggledAddForm(),
            toView: attributes =>
              h.button([...attributes.button, h.Class('btn primary')], ['+ Add first offer']),
          },
          h,
        )
      : Button.view(
          {
            onClick: Message.ClickedResetFilters(),
            toView: attributes =>
              h.button([...attributes.button, h.Class('btn ghost')], ['Reset filters']),
          },
          h,
        ),
  ])

const rowKey = (row: PromoRow, index: number): string =>
  row.id !== '' ? row.id : `${row.service}-${index}`

const findDraggedRow = (
  rows: ReadonlyArray<PromoRow>,
  draggedId: string,
): PromoRow | null =>
  Option.getOrElse(
    Array.findFirst(rows, row => row.id === draggedId),
    () => null,
  )

const ghostElement = (
  draggedRow: PromoRow | null,
  model: Model,
  h: HtmlBuilder<Message>,
): Html =>
  Option.match(
    Option.flatMap(
      DragAndDrop.ghostStyle(model.dragAndDrop),
      ghostStyle => {
        if (draggedRow === null) return Option.none()
        return Option.some({ ghostStyle, row: draggedRow })
      },
    ),
    {
      onNone: () => h.empty,
      onSome: ({ ghostStyle, row }) =>
        h.div(
          [
            h.Style(ghostStyle as unknown as Record<string, string>),
            h.Class('card ghost'),
            h.AriaHidden(true),
          ],
          [cardBodyContent(row, h, false)],
        ),
    },
  )

const dropPlaceholder = (
  row: PromoRow | null,
  h: HtmlBuilder<Message>,
): Html =>
  h.keyed('li')(
    'drop-placeholder',
    [h.Class('drop-placeholder'), h.AriaHidden(true)],
    row === null ? [] : [h.div([h.Class('slot-inner')], [cardBodyContent(row, h, false)])],
  )

const cardElement = (
  row: PromoRow,
  index: number,
  status: string,
  model: Model,
  h: HtmlBuilder<Message>,
  dragging: boolean,
  draggedId: string,
): Html => {
  const confirming = Option.exists(model.maybeConfirmingDeleteId, id => id === row.id)
  const deleting = HashMap.has(model.deletingIds, row.id)

  const dragSurface = h.div(
    [
      ...DragAndDrop.draggable(
        {
          model: model.dragAndDrop,
          toParentMessage: message =>
            Message.GotDragAndDropMessage({ message }),
          itemId: row.id,
          containerId: status,
          index,
        },
        h,
      ),
      h.Class('card-body'),
    ],
    [cardBodyContent(row, h, false)],
  )

  return h.keyed('li')(
    rowKey(row, index),
    [
      h.Class(
        `card${dragging && row.id === draggedId ? ' is-source' : ''}${
          confirming ? ' is-confirming-delete' : ''
        }${deleting ? ' is-deleting' : ''}`,
      ),
    ],
    [dragSurface, rowActions(row, model, h, false)],
  )
}

const columnView = (
  status: string,
  rows: ReadonlyArray<PromoRow>,
  model: Model,
  h: HtmlBuilder<Message>,
  dragging: boolean,
  draggedId: string,
  draggedRow: PromoRow | null,
): Html => {
  const isPointerDrag = model.dragAndDrop.dragState._tag === 'Dragging'
  const maybeTarget = DragAndDrop.maybeDropTarget(model.dragAndDrop)
  const isDropTarget =
    dragging && Option.exists(maybeTarget, target => target.containerId === status)

  const droppableAttrs = (label: string) => [
    ...DragAndDrop.droppable(status, label),
    h.Class(`cards${rows.length === 0 ? ' is-empty' : ''}`),
  ]

  const emptyItem = (): Html =>
    h.li([h.Class('column-empty'), h.AriaHidden(true)], ['Drop offer here or no offers'])

  const cardList = (): Html => {
    if (!dragging) {
      if (rows.length === 0) {
        return h.ul(droppableAttrs(`${statusLabel(status)} offers`), [emptyItem()])
      }
      return h.ul(
        droppableAttrs(`${statusLabel(status)} offers`),
        Array.map(rows, (row, index) =>
          cardElement(row, index, status, model, h, dragging, draggedId),
        ),
      )
    }

    const visibleRows = Array.filter(rows, row => row.id !== draggedId)

    if (!isDropTarget) {
      return h.ul(droppableAttrs(`${statusLabel(status)} offers`), [
        ...(visibleRows.length === 0
          ? [emptyItem()]
          : Array.map(visibleRows, (row, index) =>
              cardElement(row, index, status, model, h, dragging, draggedId),
            )),
      ])
    }

    const targetIndex = Option.match(maybeTarget, {
      onNone: () => visibleRows.length,
      onSome: target => Math.min(target.index, visibleRows.length),
    })

    const elements = Array.map(visibleRows, (row, index) =>
      cardElement(row, index, status, model, h, dragging, draggedId),
    )

    // Pointer drag: show a placeholder at the exact insertion index. Keyboard
    // drag: show the carried card itself in its live target slot.
    const insertElement = isPointerDrag
      ? dropPlaceholder(draggedRow, h)
      : draggedRow !== null
        ? cardElement(draggedRow, targetIndex, status, model, h, dragging, draggedId)
        : dropPlaceholder(null, h)

    const withInsert = Option.getOrElse(
      Array.insertAt(elements, targetIndex, insertElement),
      () => [...elements, insertElement],
    )

    return h.ul(droppableAttrs(`${statusLabel(status)} offers`), withInsert)
  }

  return h.div([h.Class(`column${isDropTarget ? ' drop-target' : ''}`)], [
    h.div([h.Class('column-head')], [
      h.span([h.Class(`dot st-${status}`)], []),
      h.h2([h.Class('column-title')], [statusLabel(status)]),
      h.span([h.Class('column-count')], [String(rows.length)]),
    ]),
    cardList(),
  ])
}

const cardBodyContent = (
  row: PromoRow,
  h: HtmlBuilder<Message>,
  showBadge: boolean,
): Html => {
  const exp = expiryInfo(row.expiry)
  const showExpiry = exp.urgency !== 'none'

  return h.div([h.Class('card-inner')], [
    h.div([h.Class('card-top')], [
      h.span([h.Class('row-service')], [pick(row.service)]),
      h.div([h.Class('card-top-right')], [
        ...(showExpiry ? [h.span([h.Class(`expiry-pill exp-${exp.urgency}`)], [exp.label])] : []),
        h.span([h.Class('grip'), h.AriaHidden(true)], [
          ...repeat(6, () => h.span([h.Class('grip-dot')], [])),
        ]),
      ]),
    ]),
    h.div([h.Class('row-subject')], [pick(row.subject)]),
    h.div([h.Class('row-deal')], [pick(row.deal)]),
    ...(row.notes !== '' ? [h.div([h.Class('row-notes')], [row.notes])] : []),
    h.div([h.Class('row-meta')], [
      ...(showBadge ? [h.span([h.Class(`badge st-${row.status}`)], [statusLabel(row.status)])] : []),
      ...(row.account !== '' ? [h.span([h.Class('meta-pill')], [row.account])] : []),
      ...(row.kind !== '' ? [h.span([h.Class('meta-pill')], [kindLabel(row.kind)])] : []),
      ...(row.date !== '' ? [h.span([h.Class('meta-pill')], [row.date])] : []),
      ...(row.domain !== '' ? [h.span([h.Class('meta-pill')], [row.domain])] : []),
    ]),
  ])
}

const insightView = (row: PromoRow, h: HtmlBuilder<Message>): Html => {
  const exp = expiryInfo(row.expiry)
  const pill = exp.urgency === 'none' ? [] : [h.span([h.Class(`expiry-pill exp-${exp.urgency}`)], [exp.label])]

  return h.div([h.Class('insight')], [
    h.span([h.Class('insight-label')], ['Next to watch']),
    h.span([], [pick(row.service)]),
    ...pill,
    ...(row.url !== ''
      ? [
          h.a(
            [
              h.Href(row.url),
              h.Target('_blank'),
              h.Rel('noreferrer noopener'),
              h.Class('open-link'),
            ],
            ['Open ↗'],
          ),
        ]
      : []),
  ])
}

const rowActions = (
  row: PromoRow,
  model: Model,
  h: HtmlBuilder<Message>,
  boardMode: boolean,
): Html => {
  const confirming = Option.exists(model.maybeConfirmingDeleteId, id => id === row.id)
  const deleting = HashMap.has(model.deletingIds, row.id)
  const patching = HashMap.has(model.patchingIds, row.id)

  if (deleting) {
    return h.div([h.Class('row-actions')], [
      h.span([h.Class('deleting-note')], ['Deleting…']),
    ])
  }

  if (confirming) {
    return h.div(
      [
        h.Class('delete-confirm'),
        h.OnKeyDownSelfPreventDefault(key =>
          key === 'Escape'
            ? Option.some(Message.CancelledDeletePromo())
            : Option.none(),
        ),
      ],
      [
        h.span([h.Class('delete-confirm-text')], ['Delete permanently?']),
        Button.view(
          {
            onClick: Message.CancelledDeletePromo(),
            toView: attributes =>
              h.button([...attributes.button, h.Class('mini-btn')], ['Cancel']),
          },
          h,
        ),
        Button.view(
          {
            onClick: Message.ConfirmedDeletePromo({ id: row.id, service: row.service }),
            toView: attributes =>
              h.button([...attributes.button, h.Class('mini-btn danger')], ['Delete']),
          },
          h,
        ),
      ],
    )
  }

  return h.div([h.Class('row-actions')], [
    h.div([h.Class('row-links')], [
      ...(row.url !== ''
        ? [
            h.a(
              [h.Href(row.url), h.Target('_blank'), h.Rel('noreferrer noopener')],
              ['Open ↗'],
            ),
          ]
        : []),
      ...(row.proof !== ''
        ? [
            h.a(
              [h.Href(row.proof), h.Target('_blank'), h.Rel('noreferrer noopener')],
              ['Proof ↗'],
            ),
          ]
        : []),
      ...(row.email_url !== ''
        ? [
            h.a(
              [
                h.Href(row.email_url),
                h.Target('_blank'),
                h.Rel('noreferrer noopener'),
              ],
              ['Email ↗'],
            ),
          ]
        : []),
    ]),
    h.div([h.Class('row-action-buttons')], [
      Button.view(
        {
          onClick: Message.ClickedCycleStatus({ id: row.id, next: nextStatus(row.status) }),
          isDisabled: patching,
          toView: attributes =>
            h.button(
              [...attributes.button, h.Class('mini-btn')],
              [patching ? '…' : `→ ${statusLabel(nextStatus(row.status))}`],
            ),
        },
        h,
      ),
      Button.view(
        {
          onClick: Message.RequestedDeletePromo({ id: row.id }),
          toView: attributes =>
            h.button(
              [
                ...attributes.button,
                h.Class('icon-btn danger-hover'),
                h.AriaLabel(`Delete ${row.service}`),
                h.Title('Delete offer'),
              ],
              ['✕'],
            ),
        },
        h,
      ),
    ]),
  ])
}

const toastView = (model: Model, h: HtmlBuilder<Message>): Html =>
  Option.match(model.maybeToast, {
    onNone: () => h.empty,
    onSome: toast =>
      h.div(
        [
          h.Class(`toast toast-${toast.tone}`),
          h.Role(toast.tone === 'error' ? 'alert' : 'status'),
          h.AriaLive(toast.tone === 'error' ? 'assertive' : 'polite'),
        ],
        [
          h.span([h.Class('toast-dot')], []),
          h.span([h.Class('toast-text')], [toast.text]),
          Button.view(
            {
              onClick: Message.DismissedToast(),
              toView: attributes =>
                h.button(
                  [...attributes.button, h.Class('toast-dismiss'), h.AriaLabel('Dismiss notification')],
                  ['×'],
                ),
            },
            h,
          ),
        ],
      ),
  })

const stateBanner = (
  text: string,
  isError: boolean,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [
      h.Class(`state-banner${isError ? ' error' : ''}`),
      isError ? h.Role('alert') : h.Role('status'),
    ],
    [
      text,
      ...(isError
        ? [
            Button.view(
              {
                onClick: Message.ClickedRefresh(),
                toView: attributes =>
                  h.button(
                    [...attributes.button, h.Class('btn retry')],
                    ['Retry'],
                  ),
              },
              h,
            ),
          ]
        : []),
    ],
  )
