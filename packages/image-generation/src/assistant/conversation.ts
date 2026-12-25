import { FileSystem, type HttpClient, Path } from "@effect/platform"
import { type AssistantModel, type AssistantModels, AssistantRefused, type ImageModel, ImageStorageFailed, WorkflowConversation, type WorkflowId, WorkflowMessage, type WorkflowNotFound, type WorkflowView } from "@magnitudedev/acn-protocol"
import { type BaseCallOptions, type BoundModel, type Message, Prompt, type StreamStartFailure, type TerminalMessage } from "@magnitudedev/ai"
import { createHarness, createToolResultFormatter, type HarnessEvent, type LiveTurn, type TurnOutcome } from "@magnitudedev/harness"
import { writeFileAtomic } from "@magnitudedev/utils/atomic-file"
import { Effect, Exit, FiberMap, Option, Ref, Schema, type Scope, Stream, SubscriptionRef } from "effect"
import { announceChanges } from "../announce"
import type { KnownFiles } from "../check"
import type { NodeDescriptions } from "../comfy-client"
import type { WorkflowStore } from "../workflow-store"
import { instructions, requestWith } from "./instructions"
import { makeAssistantToolkit, MAX_TRIES, type Progress, refuse } from "./toolkit"

/** Times the model may answer to one request, looking things up included. */
const MAX_TURNS = 16
/** Earlier messages the model sees. The workflow itself is always sent as it is now. */
const REMEMBERED = 12

/** The chat models on this computer. */
export interface AssistantChat {
  readonly installed: Effect.Effect<ReadonlyArray<AssistantModel>>
  /** The model Chat used last. */
  readonly lastUsed: Effect.Effect<Option.Option<string>>
  readonly bind: (model: string) => Effect.Effect<Pick<BoundModel<BaseCallOptions, StreamStartFailure>, "stream">>
  /** Held for a whole answer, so an image doesn't start in the middle of one. */
  readonly turn: Effect.Effect<void, never, Scope.Scope>
}

export interface ImageAssistant {
  /** Starts an answer; `conversation` shows how it goes. */
  readonly send: (id: WorkflowId, text: string) => Effect.Effect<void, AssistantRefused | WorkflowNotFound | ImageStorageFailed>
  readonly stop: (id: WorkflowId) => Effect.Effect<void>
  readonly conversation: (id: WorkflowId) => Effect.Effect<WorkflowConversation, ImageStorageFailed>
  /** Drops the conversation of a workflow that's gone. */
  readonly forget: (id: WorkflowId) => Effect.Effect<void, ImageStorageFailed>
  readonly models: Effect.Effect<AssistantModels>
  readonly setModel: (model: string) => Effect.Effect<void, ImageStorageFailed>
}

type Answer = Extract<WorkflowMessage, { readonly _tag: "Assistant" }>
type Live = ReadonlyMap<WorkflowId, Pick<Answer, "text" | "changes">>
const Saved = Schema.Array(WorkflowMessage)
const Choice = Schema.Struct({ model: Schema.String })

const joined = (...parts: ReadonlyArray<string>) => parts.filter(part => part.trim() !== "").join("\n\n")
const said = (text: string): Message => ({ _tag: "UserMessage", parts: [{ _tag: "TextPart", text }] })
const remembered = (message: WorkflowMessage): Message => message._tag === "User" ? said(message.text) : {
  _tag: "AssistantMessage", reasoning: Option.none(), toolCalls: Option.none(),
  text: Option.some(joined(message.text, message.changes.length === 0 ? "(No changes were made.)" : `(Changes made: ${message.changes.join("; ")}.)`)),
}
const failed = (message: string): Answer["end"] => ({ _tag: "Failed", message })

/** How a turn that isn't followed by another ended. */
const endOf = (outcome: TurnOutcome): Answer["end"] => {
  switch (outcome._tag) {
    case "Completed": return { _tag: "Done" }
    case "OutputTruncated": return failed("The chat model ran out of room for its answer.")
    case "ModelInstanceStopped": return failed("The chat model was stopped.")
    default: return failed("The chat model’s answer broke off.")
  }
}
/** Why a tool call didn't fit its tool, when that's what ended a turn. */
const malformedCall = (outcome: TurnOutcome) => {
  if (outcome._tag !== "StreamFailed") return Option.none()
  const { cause } = outcome.terminal
  if (cause._tag !== "StreamProviderCorrectnessViolation" || cause.violation._tag !== "InvalidConstrainedOutput" || cause.violation.output._tag !== "InvalidToolInput") return Option.none()
  return Option.some({ call: cause.violation.output.toolCallId, reason: `The call doesn’t fit the tool: ${cause.violation.output.issue.message}` })
}

export const makeImageAssistant = (options: {
  readonly directory: string
  readonly workflows: WorkflowStore
  readonly nodes: Effect.Effect<NodeDescriptions>
  readonly files: KnownFiles
  readonly models: Effect.Effect<ReadonlyArray<ImageModel>>
  readonly chat: AssistantChat
  readonly onChange: Effect.Effect<void>
}): Effect.Effect<ImageAssistant, never, FileSystem.FileSystem | Path.Path | HttpClient.HttpClient | Scope.Scope> => Effect.gen(function* () {
  const { chat, workflows } = options
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path | HttpClient.HttpClient>()
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = path.join(options.directory, "assistant")
  const choiceFile = path.join(options.directory, "assistant-model.json")
  const fileOf = (id: WorkflowId) => path.join(directory, `${id}.json`)
  const lock = yield* Effect.makeSemaphore(1)
  const live = yield* SubscriptionRef.make<Live>(new Map())
  const storage = (doing: string) => (error: { readonly message: string }) => new ImageStorageFailed({ message: `Couldn’t ${doing}: ${error.message}` })

  const read = <A, I>(file: string, schema: Schema.Schema<A, I>, empty: A) => fs.exists(file).pipe(
    Effect.flatMap(exists => exists ? Effect.flatMap(fs.readFileString(file), Schema.decode(Schema.parseJson(schema))) : Effect.succeed(empty)),
    Effect.mapError(storage("read the conversation")))
  const write = <A, I>(file: string, schema: Schema.Schema<A, I>, value: A) => Schema.encode(Schema.parseJson(schema))(value).pipe(
    Effect.flatMap(text => writeFileAtomic(file, text)), Effect.mapError(storage("save the conversation")), Effect.provide(context), Effect.zipRight(options.onChange))
  const messagesOf = (id: WorkflowId) => read(fileOf(id), Saved, [])
  const show = (id: WorkflowId, change: (answer: Pick<Answer, "text" | "changes">) => Pick<Answer, "text" | "changes">) =>
    SubscriptionRef.update(live, all => new Map(all).set(id, change(all.get(id) ?? { text: "", changes: [] })))

  // Stopping the service waits for its answers to be saved as stopped.
  const answers = yield* FiberMap.make<WorkflowId>()
  yield* announceChanges(live.changes, options.onChange).pipe(Effect.forkScoped)

  const models = Effect.gen(function* () {
    const installed = yield* chat.installed
    const find = (id: string) => Option.fromNullable(installed.find(model => model.id === id))
    const chosen = yield* read(choiceFile, Schema.NullOr(Choice), null).pipe(Effect.orElseSucceed(() => null))
    const current = Option.flatMap(Option.fromNullable(chosen), ({ model }) => find(model))
    return { installed, current: Option.isSome(current) ? current : Option.flatMap(yield* chat.lastUsed, find) } satisfies AssistantModels
  })

  /** Lets the model work until it has nothing more to do, or may not go on. */
  const answer = (id: WorkflowId, model: string, earlier: ReadonlyArray<WorkflowMessage>, request: string, view: WorkflowView): Effect.Effect<Answer["end"], StreamStartFailure> => Effect.gen(function* () {
    yield* chat.turn
    const progress = yield* Ref.make<Progress>({ changes: [], refusals: [] })
    const toolkit = makeAssistantToolkit({ id, workflows, nodes: options.nodes, files: options.files, progress })
    const harness = createHarness({ model: yield* chat.bind(model), toolkit })
    const format = createToolResultFormatter(toolkit)
    const messages: Message[] = [...earlier.slice(-REMEMBERED).map(remembered)]
    let last: TerminalMessage = { _tag: "UserMessage", parts: [{ _tag: "TextPart", text: requestWith(request, view, yield* options.models) }] }

    for (let turns = 0; turns < MAX_TURNS; turns++) {
      const { text: before = "" } = (yield* SubscriptionRef.get(live)).get(id) ?? {}
      const turn: LiveTurn = yield* harness.runTurn(Prompt.from({ system: instructions, messages: [...messages, last] }))
      const { outcome } = yield* Stream.runFoldEffect(turn.events, { text: "", outcome: Option.none<TurnOutcome>() }, (seen, event: HarnessEvent) => Effect.gen(function* () {
        if (event._tag === "TurnEnd") return { ...seen, outcome: Option.some(event.outcome) }
        const text = event._tag === "MessageDelta" ? seen.text + event.text : seen.text
        if (event._tag === "MessageDelta" || event._tag === "ToolExecutionEnded") {
          const { changes } = yield* Ref.get(progress)
          yield* show(id, () => ({ text: joined(before, text), changes }))
        }
        return { ...seen, text }
      }))
      if (Option.isNone(outcome)) return failed("The chat model’s answer broke off.")
      const malformed = malformedCall(outcome.value)
      if (Option.isSome(malformed)) yield* Ref.update(progress, refuse(malformed.value.reason))

      const { changes, refusals } = yield* Ref.get(progress)
      if (refusals.length >= MAX_TRIES) {
        const unchanged = changes.length === 0 ? "so the workflow is as it was" : "so only the changes listed here were made"
        yield* show(id, ({ text }) => ({ text: joined(text, `I couldn’t make that change, ${unchanged}. ${refusals.at(-1)}`), changes }))
        return endOf({ _tag: "Completed", toolCallsCount: 0, requestId: null })
      }
      const { assistantMessage, toolResults } = (yield* Ref.get(turn.state)).canonical
      const goesOn = Option.isSome(malformed) || (outcome.value._tag === "Completed" && toolResults.length > 0)
      if (!goesOn) return endOf(outcome.value)
      const results = toolResults.map((entry): TerminalMessage => ({
        _tag: "ToolResultMessage", toolCallId: entry.toolCallId, providerToolCallId: entry.providerToolCallId, toolName: entry.toolName,
        parts: Option.isSome(malformed) && malformed.value.call === entry.toolCallId ? [{ _tag: "TextPart", text: `Refused, and nothing was changed. ${malformed.value.reason}` }] : format(entry),
      }))
      messages.push(last, assistantMessage, ...results.slice(0, -1))
      last = results.at(-1)!
    }
    return failed("The chat model took too many steps.")
  }).pipe(Effect.scoped, Effect.provide(context))

  const send = (id: WorkflowId, text: string) => Effect.gen(function* () {
    if (yield* FiberMap.has(answers, id)) return yield* new AssistantRefused({ reason: "AlreadyAnswering" })
    const { current } = yield* models
    if (Option.isNone(current)) return yield* new AssistantRefused({ reason: "NoModel" })
    if (!current.value.usesTools) return yield* new AssistantRefused({ reason: "ModelCannotUseTools" })
    const view = yield* workflows.get(id)
    const earlier = yield* messagesOf(id)
    const asked: ReadonlyArray<WorkflowMessage> = [...earlier, { _tag: "User", text }]
    yield* write(fileOf(id), Saved, asked)
    yield* show(id, () => ({ text: "", changes: [] }))
    const finish = (exit: Exit.Exit<Answer["end"], StreamStartFailure>) => Effect.gen(function* () {
      if (Exit.isFailure(exit) && !Exit.isInterrupted(exit)) yield* Effect.logWarning("The image assistant couldn’t answer").pipe(Effect.annotateLogs({ cause: exit.cause.toString() }))
      const end: Answer["end"] = Exit.isSuccess(exit) ? exit.value : Exit.isInterrupted(exit) ? { _tag: "Stopped" } : failed("The chat model couldn’t answer.")
      const { text = "", changes = [] } = (yield* SubscriptionRef.get(live)).get(id) ?? {}
      yield* write(fileOf(id), Saved, [...asked, { _tag: "Assistant", text, changes, end }]).pipe(Effect.catchAll(error => Effect.logWarning(error.message)))
      yield* SubscriptionRef.update(live, all => new Map([...all].filter(([other]) => other !== id)))
    })
    yield* FiberMap.run(answers, id, Effect.uninterruptibleMask(restore => restore(answer(id, current.value.id, earlier, text, view)).pipe(Effect.exit, Effect.flatMap(finish))))
  }).pipe(lock.withPermits(1))
  const stop = (id: WorkflowId) => FiberMap.remove(answers, id)

  return {
    send, stop, models,
    conversation: id => Effect.gen(function* () {
      const answering = Option.fromNullable((yield* SubscriptionRef.get(live)).get(id))
      return { messages: yield* messagesOf(id), answering }
    }),
    forget: id => stop(id).pipe(Effect.zipRight(fs.remove(fileOf(id), { force: true })), Effect.mapError(storage("delete the conversation")), Effect.zipRight(options.onChange)),
    setModel: model => write(choiceFile, Choice, { model }),
  }
})
