import { Effect, Schema, pipe } from 'effect'
import { Command } from 'foldkit'

import {
  createPromo,
  deletePromo,
  fetchPromos,
  fetchStats,
  patchPromoStatus,
} from './data'
import { Message } from './message'

export const FetchPromos = Command.define('FetchPromos', {
  messages: [Message.SettledFetchPromos],
  execute: pipe(
    fetchPromos,
    Effect.result,
    Effect.map(result => Message.SettledFetchPromos({ result })),
  ),
})

export const FetchStats = Command.define('FetchStats', {
  messages: [Message.SettledFetchStats],
  execute: pipe(
    fetchStats,
    Effect.result,
    Effect.map(result => Message.SettledFetchStats({ result })),
  ),
})

export const PatchStatus = Command.define('PatchStatus', {
  args: { id: Schema.String, service: Schema.String, next: Schema.String },
  messages: [Message.SettledPatchStatus],
  execute: ({ id, service, next }) =>
    pipe(
      patchPromoStatus(id, next),
      Effect.result,
      Effect.map(result =>
        Message.SettledPatchStatus({ id, service, next, result }),
      ),
    ),
})

export const DeletePromo = Command.define('DeletePromo', {
  args: { id: Schema.String, service: Schema.String },
  messages: [Message.SettledDeletePromo],
  execute: ({ id, service }) =>
    pipe(
      deletePromo(id),
      Effect.result,
      Effect.map(result => Message.SettledDeletePromo({ id, service, result })),
    ),
})

export const CreatePromo = Command.define('CreatePromo', {
  args: {
    service: Schema.String,
    deal: Schema.optional(Schema.String),
    status: Schema.optional(Schema.String),
    account: Schema.optional(Schema.String),
    expiry: Schema.optional(Schema.String),
    url: Schema.optional(Schema.String),
    notes: Schema.optional(Schema.String),
    kind: Schema.optional(Schema.String),
  },
  messages: [Message.SettledCreatePromo],
  execute: args =>
    pipe(
      createPromo(args),
      Effect.result,
      Effect.map(result => Message.SettledCreatePromo({ service: args.service, result })),
    ),
})

export const AutoDismissToast = Command.define('AutoDismissToast', {
  args: { id: Schema.Number, durationMs: Schema.Number },
  messages: [Message.ExpiredToast],
  execute: ({ id, durationMs }) =>
    pipe(
      Effect.sleep(durationMs),
      Effect.map(() => Message.ExpiredToast({ id })),
    ),
})
