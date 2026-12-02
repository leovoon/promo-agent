import { Schema } from 'effect'
import { DragAndDrop } from '@foldkit/ui'
import { defineMessageUnion } from 'foldkit/message'

import { PromosResponse, StatsResponse } from './data'

export const Message = defineMessageUnion({
  SettledFetchPromos: { result: Schema.Result(PromosResponse, Schema.String) },
  SettledFetchStats: { result: Schema.Result(StatsResponse, Schema.String) },
  ClickedRefresh: {},
  ClickedSearch: { value: Schema.String },
  ClickedStatusFilter: { status: Schema.Option(Schema.String) },
  ClickedCycleStatus: { id: Schema.String, next: Schema.String },
  SettledPatchStatus: {
    id: Schema.String,
    service: Schema.String,
    next: Schema.String,
    result: Schema.Result(Schema.Unknown, Schema.String),
  },
  GotDragAndDropMessage: { message: DragAndDrop.Message },

  // Delete flow (two-step inline confirmation)
  RequestedDeletePromo: { id: Schema.String },
  CancelledDeletePromo: {},
  ConfirmedDeletePromo: { id: Schema.String, service: Schema.String },
  SettledDeletePromo: {
    id: Schema.String,
    service: Schema.String,
    result: Schema.Result(Schema.Unknown, Schema.String),
  },

  // Filtering UX
  ChangedAccountFilter: { account: Schema.Option(Schema.String) },
  ClickedResetFilters: {},

  // Toasts
  DismissedToast: {},
  ExpiredToast: { id: Schema.Number },

  // Quick-add offer form
  ToggledAddForm: {},
  UpdatedAddField: {
    field: Schema.Literals([
      'service',
      'deal',
      'status',
      'account',
      'expiry',
      'url',
      'notes',
    ]),
    value: Schema.String,
  },
  SubmittedAddForm: {},
  SettledCreatePromo: {
    service: Schema.String,
    result: Schema.Result(Schema.Unknown, Schema.String),
  },
})
export type Message = typeof Message.Type
