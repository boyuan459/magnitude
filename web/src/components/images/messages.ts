import { Option } from "effect"
import { formatStorageSize } from "@magnitudedev/client-common"
import type { ImageNotFound, ImageRun, PictureRefused, AssistantRefused, DownloadFailure, ImageRunRefused, ModelFile, ModelFileRefused, RunFailure, WorkflowId, WorkflowImportFault, WorkflowView } from "@magnitudedev/sdk"
import type { NoticeContent } from "../error-notice"

/** Why an image can't be made now; nothing when it can. */
export const generateBlocker = ({ connected, workflow, files }: {
  connected: boolean
  workflow: Pick<WorkflowView, "problems" | "draft">
  files: ReadonlyArray<ModelFile> | undefined
}): string | undefined => {
  if (!connected) return "Connect ComfyUI to generate"
  if (workflow.problems[0] !== undefined) return workflow.problems[0]
  if (files === undefined) return "Checking the models…"
  const needed = files.filter(({ state }) => state._tag !== "Ready")
  const picture = workflow.draft.settings.find(setting => setting._tag === "Image" && setting.value === null)
  if (needed.length === 0) return picture && `Choose a ${picture.label.toLowerCase()} to generate`
  const absent = needed.find(({ state }) => state._tag === "NotAvailable")
  if (absent !== undefined) return `ComfyUI doesn’t have ${absent.filename}`
  if (needed.some(({ state }) => state._tag === "NeedsAddOn")) return "Install the add-on this model size needs, or choose another size"
  if (needed.every(({ state }) => state._tag === "Downloading")) return "Waiting for the models to download"
  return `Download ${needed.length === 1 ? "1 model" : `${needed.length} models`} to generate`
}

/** Something that went wrong, known by what caused it, and how to say so. */
export interface Problem { readonly cause: unknown; readonly notice: NoticeContent & { readonly fixable?: boolean } }

/** The first problem the user hasn't dealt with, so an old one never hides a new one. */
export const openProblem = (problems: ReadonlyArray<Problem>, dealtWith: ReadonlySet<unknown>): Problem | undefined => problems.find(({ cause }) => !dealtWith.has(cause))

/** A notice, and whether changing the workflow could help. */
interface RunNotice extends NoticeContent { readonly fixable: boolean }

export const runFailureNotice = (failure: RunFailure): RunNotice => {
  switch (failure._tag) {
    case "OutOfMemory": return { fixable: false, title: "The graphics card ran out of memory", description: "Choose a smaller size or fewer images. A smaller model size also needs less memory." }
    case "StoppedResponding": return { fixable: false, title: "ComfyUI stopped answering", description: "Check that it’s still running. If it finished the image, it will appear here once ComfyUI answers again." }
    case "Lost": return { fixable: false, title: "ComfyUI lost this image", description: "It was restarted, or the file was removed, before Magnitude could save it. Generate it again." }
    case "Rejected": return { fixable: true, title: "ComfyUI refused the workflow", description: failure.reasons.join(" ") }
    case "Failed": return { fixable: true, title: "The image couldn’t be made", description: failure.message }
  }
}

/** Why the last image wasn't made, on the workflow it was made with. */
export const runProblems = (run: Option.Option<ImageRun>, workflow: WorkflowId): ReadonlyArray<Problem> =>
  Option.toArray(run).flatMap(({ id, workflow: made, state }) => made === workflow && state._tag === "Failed" ? [{ cause: `${id} ${state.failure._tag}`, notice: runFailureNotice(state.failure) }] : [])

export const runRefusedNotice = ({ reason }: ImageRunRefused): RunNotice => {
  switch (reason._tag) {
    case "NotConnected": return { fixable: false, title: "ComfyUI isn’t answering", description: "Start ComfyUI, then generate again." }
    case "AlreadyRunning": return { fixable: false, title: "An image is still being made", description: "Wait until it’s finished, or cancel it." }
    case "NotReady": return { fixable: false, title: "Something is still missing", description: `ComfyUI doesn’t have ${reason.missing.join(", ")}.` }
    case "Invalid": return { fixable: true, title: "ComfyUI can’t run this workflow", description: reason.reasons.join(" ") }
    case "ChatIsBusy": return { fixable: false, title: "Your chat model is busy", description: "Wait until it has answered, then generate again." }
  }
}

export const assistantRefusalNotice = (reason: AssistantRefused["reason"]): NoticeContent => {
  switch (reason) {
    case "NoModel": return { title: "Choose a chat model first" }
    case "ModelCannotUseTools": return { title: "This chat model can’t change workflows", description: "Choose another one." }
    case "AlreadyAnswering": return { title: "The assistant is still answering", description: "Wait until it has finished, or stop it." }
  }
}

export const downloadNotice = (reason: ModelFileRefused["reason"]): NoticeContent => {
  switch (reason._tag) {
    case "NotConnected": return { title: "ComfyUI isn’t connected", description: "Connect it first, so Magnitude knows where its models go." }
    case "RemoteComfyUI": return { title: "ComfyUI is on another computer", description: "Download the file there, into ComfyUI’s models folder." }
    case "NoModelsFolder": return { title: "Where does ComfyUI keep its models?", description: "Choose the models folder in the ComfyUI details above." }
    case "FolderNotSearched": return { title: "ComfyUI doesn’t look in this folder", description: `Choose the models folder ComfyUI uses instead of ${reason.path}.` }
    case "NotEnoughSpace": return { title: "Not enough disk space", description: `The download needs ${formatStorageSize(reason.neededBytes)}, and ${formatStorageSize(reason.freeBytes)} is free.` }
    case "CannotWrite": return { title: "The file couldn’t be changed", description: `Magnitude can’t write to ${reason.path}.` }
    case "NotOurs": return { title: "The file wasn’t deleted", description: "It has changed since Magnitude downloaded it. Delete it yourself if you no longer need it." }
    case "NotListed": return { title: "Magnitude doesn’t offer this model" }
  }
}

/** Why a picture can't be used; none when it isn't the picture's fault. */
export const pictureNotice = (error: Option.Option<PictureRefused | ImageNotFound>): NoticeContent => Option.match(error, {
  onNone: () => ({ title: "The picture wasn’t added", description: "Try again." }),
  onSome: error => error._tag === "PictureRefused"
    ? error.reason === "TooLarge" ? { title: "This picture is too large", description: "Choose one under 40 MB." } : { title: "This file can’t be used", description: "Choose a PNG, JPEG or WebP picture." }
    : { title: "This image was deleted", description: "Choose another." },
})

export const importFaultNotice = (fault: WorkflowImportFault): NoticeContent => {
  switch (fault._tag) {
    case "NeverConnected": return { title: "Connect ComfyUI first", description: "Magnitude needs to know which nodes your ComfyUI has." }
    case "OrdinaryFormat": return { title: "This file is in ComfyUI’s ordinary format", description: "Open the workflow in ComfyUI, choose File, then Export (API), and import that file." }
    case "NotAWorkflow": return { title: "This isn’t a ComfyUI workflow", description: "Choose a JSON file that ComfyUI exported with File, then Export (API)." }
    case "NoImageOutput": return { title: "This workflow doesn’t save a picture", description: "Add a Save Image node in ComfyUI, then export it again." }
    case "UnsafeFileName": return { title: "This workflow was refused", description: `It loads ${fault.filename}, which is outside ComfyUI’s models folders.` }
  }
}

export const downloadFailureText: Readonly<Record<DownloadFailure, string>> = {
  Network: "The download was interrupted",
  Disk: "Couldn’t write the file",
  Corrupt: "The file arrived damaged and was discarded",
}
