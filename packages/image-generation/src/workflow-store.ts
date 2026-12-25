import { isDeepStrictEqual } from "node:util"
import { FileSystem, Path } from "@effect/platform"
import {
  ImageStorageFailed, WorkflowAuthor, WorkflowDraft, type WorkflowEdit, WorkflowEditRefused, WorkflowId, WorkflowNotFound, type WorkflowProblem, type WorkflowSummary, type WorkflowView,
} from "@magnitudedev/acn-protocol"
import { writeFileAtomic } from "@magnitudedev/utils/atomic-file"
import { type Array as Arr, Effect, Either, Option, Schema } from "effect"
import { checkWorkflow, type KnownFiles, type ValidWorkflow } from "./check"
import type { NodeDescriptions } from "./comfy-client"
import { applyEdits } from "./edit"

/** A workflow Magnitude ships. */
export interface DefaultWorkflow { readonly id: WorkflowId; readonly name: string; readonly draft: WorkflowDraft }

/** Earlier versions kept for Undo. */
const MAX_CHANGES = 100

/** Null stands for the workflow as it began, so a default nobody has edited follows app updates. */
const Version = Schema.NullOr(WorkflowDraft)
const Change = Schema.Struct({
  before: Version,
  author: WorkflowAuthor,
  summary: Schema.String,
  /** Changes in a row with the same key count as one, as typing does. */
  key: Schema.NullOr(Schema.String),
})
const Saved = Schema.Struct({
  /** What an imported workflow began as; a default's beginning is the one Magnitude ships. */
  imported: Schema.NullOr(Schema.Struct({ name: Schema.String, draft: WorkflowDraft })),
  current: Version,
  changes: Schema.Array(Change),
})
type Saved = typeof Saved.Type

interface Loaded { readonly id: WorkflowId; readonly name: string; readonly origin: WorkflowSummary["origin"]; readonly base: WorkflowDraft; readonly saved: Saved }

export interface WorkflowChange { readonly author: WorkflowAuthor; readonly summary: string }
type EditError = WorkflowNotFound | WorkflowEditRefused | ImageStorageFailed

export interface WorkflowStore {
  readonly list: Effect.Effect<ReadonlyArray<WorkflowSummary>, ImageStorageFailed>
  readonly get: (id: WorkflowId) => Effect.Effect<WorkflowView, WorkflowNotFound | ImageStorageFailed>
  /** The workflow if ComfyUI can run it now. */
  readonly getValid: (id: WorkflowId) => Effect.Effect<ValidWorkflow, EditError>
  /** Makes every edit or none. */
  readonly edit: (id: WorkflowId, edits: Arr.NonEmptyReadonlyArray<WorkflowEdit>, change: WorkflowChange) => Effect.Effect<WorkflowView, EditError>
  readonly undo: (id: WorkflowId) => Effect.Effect<WorkflowView, EditError>
  readonly reset: (id: WorkflowId) => Effect.Effect<WorkflowView, EditError>
  readonly add: (id: WorkflowId, name: string, draft: WorkflowDraft) => Effect.Effect<WorkflowView, WorkflowEditRefused | ImageStorageFailed>
  /** Only imported workflows can be renamed or removed. */
  readonly rename: (id: WorkflowId, name: string) => Effect.Effect<WorkflowView, EditError>
  readonly remove: (id: WorkflowId) => Effect.Effect<void, EditError>
}

export const describeProblem = (problem: WorkflowProblem): string => {
  switch (problem._tag) {
    case "UnknownNode": return `Your ComfyUI doesn’t have the node ${problem.classType} (node ${problem.node}).`
    case "PaidNode": return `${problem.classType} (node ${problem.node}) uses a paid cloud service.`
    case "MissingInput": return `Node ${problem.node} needs a value for ${problem.input}.`
    case "BadValue": return `${problem.input} on node ${problem.node} must be ${problem.expected}.`
    case "BadConnection": return `${problem.input} on node ${problem.node} is connected wrongly. ${problem.detail}`
    case "Mismatch": return problem.detail
    case "Loop": return `Node ${problem.node} depends on its own result.`
    case "NoImageOutput": return "The workflow doesn’t save a picture."
    case "BrokenSetting": return `The setting ${problem.setting} is broken. ${problem.detail}`
    case "UnknownFile": return `${problem.filename} (${problem.input} on node ${problem.node}) isn’t a model Magnitude offers for this.`
  }
}

/** The only code that writes workflows. */
export const makeWorkflowStore = (options: {
  readonly directory: string
  /** May differ over time, with an app update or another graphics card. */
  readonly defaults: Effect.Effect<ReadonlyArray<DefaultWorkflow>>
  readonly nodes: Effect.Effect<NodeDescriptions>
  readonly files: KnownFiles
  readonly onChange: (id: WorkflowId) => Effect.Effect<void>
}): Effect.Effect<WorkflowStore, never, FileSystem.FileSystem | Path.Path> => Effect.gen(function* () {
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  // One lock for all: edits are quick, and two windows must not both start from the same version.
  const lock = yield* Effect.makeSemaphore(1)
  const fileOf = (id: WorkflowId) => path.join(options.directory, `${id}.json`)
  const failed = (doing: string) => (error: { readonly message: string }) => new ImageStorageFailed({ message: `Couldn’t ${doing} a workflow: ${error.message}` })

  const load = (id: WorkflowId): Effect.Effect<Loaded, WorkflowNotFound | ImageStorageFailed> => Effect.gen(function* () {
    const file = fileOf(id)
    const saved = (yield* fs.exists(file)) ? Option.some(yield* fs.readFileString(file).pipe(Effect.flatMap(Schema.decode(Schema.parseJson(Saved))))) : Option.none<Saved>()
    const shipped = (yield* options.defaults).find(workflow => workflow.id === id)
    if (shipped !== undefined) {
      return { id, name: shipped.name, origin: "Default", base: shipped.draft, saved: Option.getOrElse(saved, () => ({ imported: null, current: null, changes: [] })) } satisfies Loaded
    }
    if (Option.isNone(saved) || saved.value.imported === null) return yield* new WorkflowNotFound({ id })
    const { name, draft } = saved.value.imported
    return { id, name, origin: "Imported", base: draft, saved: saved.value } satisfies Loaded
  }).pipe(Effect.mapError(error => error._tag === "WorkflowNotFound" ? error : failed("read")(error)))

  const summary = ({ id, name, origin, saved }: Loaded): WorkflowSummary => ({ id, name, origin, edited: saved.current !== null })
  const draftOf = ({ saved, base }: Loaded) => saved.current ?? base
  const check = (draft: WorkflowDraft) => Effect.map(options.nodes, nodes => checkWorkflow(draft, nodes, options.files))
  const refused = (problems: ReadonlyArray<WorkflowProblem>) => new WorkflowEditRefused({ reasons: problems.map(describeProblem) })
  const valid = (draft: WorkflowDraft) => Effect.flatMap(check(draft), Either.mapLeft(refused))
  const view = (loaded: Loaded): Effect.Effect<WorkflowView> => Effect.map(check(draftOf(loaded)), checked => ({
    ...summary(loaded),
    draft: draftOf(loaded),
    lastChange: Option.map(Option.fromNullable(loaded.saved.changes.at(-1)), ({ author, summary }) => ({ author, summary })),
    problems: Either.match(checked, { onLeft: problems => problems.map(describeProblem), onRight: () => [] }),
  }))

  const write = (id: WorkflowId, saved: Saved) => Schema.encode(Schema.parseJson(Saved))(saved).pipe(
    Effect.flatMap(text => writeFileAtomic(fileOf(id), text)),
    Effect.mapError(failed("save")),
    Effect.provide(context),
    Effect.zipRight(options.onChange(id)),
  )
  /** Stores a version that passed the check; `null` when it's the one the workflow began as. */
  const store = (loaded: Loaded, version: ValidWorkflow, isBase: boolean, changes: Saved["changes"]) => {
    const saved: Saved = { imported: loaded.saved.imported, current: isBase ? null : version, changes: changes.slice(-MAX_CHANGES) }
    return write(loaded.id, saved).pipe(Effect.zipRight(view({ ...loaded, saved })))
  }

  return {
    list: Effect.gen(function* () {
      const names = (yield* fs.exists(options.directory)) ? yield* fs.readDirectory(options.directory) : []
      const ids = names.flatMap(name => name.endsWith(".json") ? Option.toArray(Schema.decodeUnknownOption(WorkflowId)(name.slice(0, -5))) : [])
      const defaults = yield* options.defaults
      const imported = ids.filter(id => !defaults.some(workflow => workflow.id === id)).sort()
      const loaded = yield* Effect.forEach([...defaults.map(({ id }) => id), ...imported], id => load(id).pipe(
        // One unreadable file must not hide the other workflows.
        Effect.tapError(error => Effect.logWarning(`Skipping workflow ${id}: ${error.message}`)), Effect.option))
      return loaded.flatMap(Option.toArray).map(summary)
    }).pipe(Effect.mapError(failed("list"))),
    get: id => Effect.flatMap(load(id), view),
    getValid: id => Effect.flatMap(load(id), loaded => valid(draftOf(loaded))),
    edit: (id, edits, { author, summary }) => Effect.gen(function* () {
      const loaded = yield* load(id)
      const before = draftOf(loaded)
      const changed = yield* Either.mapLeft(applyEdits(before, edits, yield* options.nodes, options.files), reason => new WorkflowEditRefused({ reasons: [reason] }))
      const candidate = yield* valid(changed)
      if (isDeepStrictEqual(candidate, before)) return yield* view(loaded)
      const [first] = edits
      const key = author === "User" && edits.length === 1 && first._tag === "SetSetting" ? first.setting : null
      const last = loaded.saved.changes.at(-1)
      const changes = key !== null && last?.key === key ? loaded.saved.changes : [...loaded.saved.changes, { before: loaded.saved.current, author, summary, key }]
      return yield* store(loaded, candidate, false, changes)
    }).pipe(lock.withPermits(1)),
    undo: id => Effect.gen(function* () {
      const loaded = yield* load(id)
      const last = loaded.saved.changes.at(-1)
      if (last === undefined) return yield* new WorkflowEditRefused({ reasons: ["There is nothing to undo."] })
      return yield* store(loaded, yield* valid(last.before ?? loaded.base), last.before === null, loaded.saved.changes.slice(0, -1))
    }).pipe(lock.withPermits(1)),
    reset: id => Effect.gen(function* () {
      const loaded = yield* load(id)
      if (loaded.saved.current === null) return yield* view(loaded)
      return yield* store(loaded, yield* valid(loaded.base), true, [...loaded.saved.changes, { before: loaded.saved.current, author: "User", summary: "Reset to default", key: null }])
    }).pipe(lock.withPermits(1)),
    add: (id, name, draft) => Effect.gen(function* () {
      const saved: Saved = { imported: { name, draft: yield* valid(draft) }, current: null, changes: [] }
      yield* write(id, saved)
      return yield* view({ id, name, origin: "Imported", base: draft, saved })
    }).pipe(lock.withPermits(1)),
    rename: (id, name) => Effect.gen(function* () {
      const loaded = yield* load(id)
      if (loaded.saved.imported === null) return yield* new WorkflowEditRefused({ reasons: ["Only workflows you imported can be renamed."] })
      const saved: Saved = { ...loaded.saved, imported: { ...loaded.saved.imported, name } }
      yield* write(id, saved)
      return yield* view({ ...loaded, name, saved })
    }).pipe(lock.withPermits(1)),
    remove: id => Effect.gen(function* () {
      const loaded = yield* load(id)
      if (loaded.origin === "Default") return yield* new WorkflowEditRefused({ reasons: ["Only workflows you imported can be deleted."] })
      yield* fs.remove(fileOf(id)).pipe(Effect.mapError(failed("delete")))
      yield* options.onChange(id)
    }).pipe(lock.withPermits(1)),
  }
})
