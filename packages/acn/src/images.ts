import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { type AssistantModel, latestResponse, type DownloadedModel, type ImageModel, Images, type ImageStorageFailed, ModelFile, type WorkflowEdit, WorkflowId, WorkflowImportRefused, type WorkflowNotFound } from "@magnitudedev/acn-protocol"
import {
  announceChanges, type AssistantChat, catalog, catalogFiles, type ComfyConnection, defaultWorkflows, describeEdits, describeModels, type ImageAssistant, type ImageRuns, type ImageStore, makeImageAssistant, makeImageRuns, makeImageStore, makeModelFiles, makePictureStore, makeWorkflowStore, type ModelFiles, type PictureStore, readWorkflowFile, shippedNodes,
  withRecommendedSizes, type WorkflowStore,
} from "@magnitudedev/image-generation"
import { type Array as Arr, Context, Effect, Either, Layer, Option, Ref, Schedule, Schema, Stream } from "effect"
import { IcnInstances } from "@magnitudedev/icn"
import { IcnProvider } from "@magnitudedev/icn/provider"
import { ProviderModelIdSchema, type ResponseStreamEvent } from "@magnitudedev/ai"
import { AcnChanges } from "./changes"
import { ChatService } from "./chat/service"
import { GpuGate } from "./gpu-gate"
import { ImageConnection, imagesDirectory } from "./image-connection"
import { LocalProviderOfferings } from "./local-provider-offerings"
import { ModelCommands } from "./model-commands"

const sameFiles = Schema.equivalence(Schema.Array(ModelFile))

/** The user's workflows, their runs in ComfyUI and the images these made. */
export class ImageStudio extends Context.Tag("@magnitudedev/acn/ImageStudio")<ImageStudio, {
  readonly workflows: WorkflowStore
  readonly runs: ImageRuns
  readonly images: ImageStore
  readonly pictures: PictureStore
  readonly files: ModelFiles
  readonly modelFilesOf: (id: WorkflowId) => Effect.Effect<ReadonlyArray<ModelFile>, WorkflowNotFound | ImageStorageFailed>
  readonly models: Effect.Effect<ReadonlyArray<ImageModel>>
  readonly downloadedModels: Effect.Effect<ReadonlyArray<DownloadedModel>, ImageStorageFailed>
  readonly assistant: ImageAssistant
}>() {}

/** How many of the latest chats are searched for an answer. */
const RECENT_CHATS = 10

/** The model of the latest chat that has an answer. */
export const lastChatModel = (chats: Pick<ChatService, "list" | "watch">): Effect.Effect<Option.Option<string>> => chats.list(0, RECENT_CHATS).pipe(
  Effect.flatMap(page => Stream.fromIterable(page.chats).pipe(
    Stream.mapEffect(({ id }) => Stream.runHead(chats.watch(id)).pipe(
      Effect.map(Option.flatMap(update => update._tag === "snapshot" ? Option.map(latestResponse(update.messages), ({ model }): string => model) : Option.none())),
      // A chat deleted meanwhile, or one that can't be read, isn't the one looked for.
      Effect.orElseSucceed(() => Option.none<string>()))),
    Stream.filterMap(model => model),
    Stream.runHead,
  )),
  Effect.orElseSucceed(() => Option.none()),
)

export const makeImageStudioLive = (dataDir: string) => Layer.scoped(ImageStudio, Effect.gen(function* () {
  const changes = yield* AcnChanges
  const connection = yield* ImageConnection
  const directory = imagesDirectory(dataDir)
  const announce = (...operations: ReadonlyArray<{ readonly _tag: string }>) => Effect.forEach(operations, ({ _tag }) => changes.publish({ operation: _tag }), { discard: true })
  const files = yield* makeModelFiles({ directory, connection, catalog, onChange: announce(Images.getModelFiles, Images.listDownloadedImageModels) })
  const workflows = yield* makeWorkflowStore({
    directory: join(directory, "workflows"),
    defaults: Effect.map(connection.gpuBytes, gpu => defaultWorkflows.map(workflow => ({ ...workflow, draft: withRecommendedSizes(workflow.draft, gpu) }))),
    nodes: Effect.map(connection.nodes, Option.getOrElse(() => shippedNodes)),
    files: catalogFiles,
    onChange: () => announce(Images.listWorkflows, Images.getWorkflow, Images.getModelFiles),
  })
  const images = yield* makeImageStore({ directory: join(directory, "saved"), onChange: announce(Images.listImages) })
  const pictures = yield* makePictureStore({ directory: join(directory, "pictures") })
  const gate = yield* GpuGate
  const commands = yield* ModelCommands
  const instances = yield* IcnInstances
  /** Takes the chat model off the graphics card, and waits until it has left. */
  const stopChatModel = commands.stopActiveModel.pipe(
    Effect.zipRight(instances.changes.pipe(Stream.filter(({ instances }) => !instances.some(({ lifecycle }) => ["Loading", "Ready", "Stopping"].includes(lifecycle._tag))), Stream.runHead)),
    Effect.timeout("20 seconds"),
    Effect.catchAll(error => Effect.logWarning(`Making an image beside the chat model, which didn’t stop: ${error.message}`)),
  )
  /** A ComfyUI on another computer has a graphics card of its own. */
  const sharesGpu = Effect.map(connection.state, state => state._tag === "Connected" && state.isLocal)
  const runs = yield* makeImageRuns({
    directory, connection, workflows, images, pictures, files: catalogFiles,
    gpu: {
      chatIsBusy: Effect.if(sharesGpu, { onTrue: () => gate.chatIsBusy, onFalse: () => Effect.succeed(false) }),
      use: (stopChat, work) => Effect.if(sharesGpu, {
        onTrue: () => Effect.scoped(Effect.all([gate.image, stopChat ? stopChatModel : Effect.void], { concurrency: 2 }).pipe(Effect.zipRight(stopChatModel), Effect.zipRight(work))),
        onFalse: () => work,
      }),
      join: work => Effect.if(sharesGpu, { onTrue: () => Effect.scoped(Effect.forkScoped(gate.image).pipe(Effect.zipRight(work))), onFalse: () => work }),
    },
  })
  // Picks up a run that outlived the service, or a ComfyUI that came back.
  yield* runs.recover.pipe(Effect.repeat(Schedule.spaced("5 seconds")), Effect.forkScoped)
  yield* announceChanges(runs.changes, announce(Images.getImageRun)).pipe(Effect.forkScoped)

  /** What clients were last told, so they hear about files that come and go without Magnitude. */
  const told = yield* Ref.make<ReadonlyMap<WorkflowId, ReadonlyArray<ModelFile>>>(new Map())
  const modelFilesOf = (id: WorkflowId) => workflows.get(id).pipe(
    Effect.flatMap(({ draft }) => files.state(draft)),
    Effect.tap(found => Ref.update(told, map => new Map(map).set(id, found))),
  )
  yield* Effect.gen(function* () {
    const before = yield* Ref.get(told)
    yield* Effect.forEach(before.keys(), modelFilesOf, { discard: true }).pipe(Effect.ignore)
    const after = yield* Ref.get(told)
    if ([...before].some(([id, found]) => !sameFiles(found, after.get(id) ?? []))) yield* announce(Images.getModelFiles)
  }).pipe(Effect.repeat(Schedule.spaced("5 seconds")), Effect.forkScoped)

  const models = Effect.gen(function* () {
    const state = yield* connection.state
    return describeModels(yield* connection.gpuBytes, state._tag === "Connected" && state.hasGguf)
  })
  const downloadedModels = Effect.gen(function* () {
    const inUse = yield* Effect.flatMap(workflows.list, Effect.forEach(({ id }) => Effect.option(workflows.get(id))))
    return (yield* files.downloaded).map(model => ({
      ...model,
      usedBy: inUse.flatMap(Option.toArray).filter(({ draft }) => draft.files.some(file => file._tag === "Listed" && file.model === model.model && file.size === model.size)).map(({ name }) => name),
    }))
  })

  const offerings = yield* LocalProviderOfferings
  const provider = yield* IcnProvider
  const chat: AssistantChat = {
    installed: Effect.map(offerings.catalog, entries => entries.filter(({ availability }) => availability._tag === "Available").map(({ providerModelId, displayName, variantLabel, capabilities }): AssistantModel =>
      ({ id: providerModelId, name: [displayName, ...Option.toArray(variantLabel)].join(" "), usesTools: capabilities.tools }))),
    lastUsed: lastChatModel(yield* ChatService),
    bind: model => Effect.map(provider.bindModel(ProviderModelIdSchema.make(model)), bound => ({
      stream: (prompt, tools, options) => Effect.map(bound.stream(prompt, tools, options), ({ events, ...result }) =>
        // How far the model has loaded isn't part of its answer.
        ({ ...result, events: Stream.filter(events, (event): event is ResponseStreamEvent => event._tag !== "preparation_update") })),
    })),
    turn: gate.chat,
  }
  const assistant = yield* makeImageAssistant({
    directory, workflows, files: catalogFiles, models, chat,
    missing: draft => Effect.map(files.state(draft), found => found.flatMap(({ filename, state }) => state._tag === "Ready" || state._tag === "Unknown" ? [] : [filename])),
    nodes: Effect.map(connection.nodes, Option.getOrElse(() => shippedNodes)),
    onChange: announce(Images.getAssistantConversation, Images.getAssistantModels),
  })
  yield* announceChanges(offerings.catalogChanges, announce(Images.getAssistantModels)).pipe(Effect.forkScoped)
  return { workflows, runs, images, pictures, files, modelFilesOf, models, downloadedModels, assistant }
}))

/** Makes edits the user asked for directly. */
export const editAsUser = (workflows: WorkflowStore, id: WorkflowId, edits: Arr.NonEmptyReadonlyArray<WorkflowEdit>) =>
  Effect.flatMap(workflows.get(id), ({ draft }) => workflows.edit(id, edits, { author: "User", summary: describeEdits(draft, edits) }))

/** Adds a workflow from a file the user chose. */
export const importWorkflow = (connection: ComfyConnection, workflows: WorkflowStore, name: string, text: string) => Effect.gen(function* () {
  const refused = (reason: WorkflowImportRefused["reason"]) => new WorkflowImportRefused({ reason })
  const nodes = yield* Effect.flatMap(connection.nodes, Effect.mapError(() => refused({ _tag: "NeverConnected" })))
  const draft = yield* Either.mapLeft(readWorkflowFile(text, nodes, catalog), refused)
  return yield* workflows.add(WorkflowId.make(`imported-${randomUUID()}`), name, draft)
})
