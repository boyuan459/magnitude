import { type ReactNode, useRef, useState } from "react"
import { Cause, Option } from "effect"
import { Atom, Result, useAtom, useAtomSet, useAtomValue } from "@effect-atom/atom-react"
import { ArrowLeftIcon } from "@phosphor-icons/react"
import { useAgentClient } from "@magnitudedev/client-common"
import { type ComfyConnectionState, type ImageRun, isRunActive, type WhenChatting, type WorkflowEdit, type WorkflowId, type WorkflowSetting, type WorkflowSummary, type WorkflowView } from "@magnitudedev/sdk"
import { ErrorNotice, NoticeAction, type NoticeContent } from "../error-notice"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog"
import { Button } from "../ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../ui/dialog"
import { useAskAssistant } from "./assistant-window"
import { ImportDialog } from "./import-dialog"
import { downloadNotice, generateBlocker, openProblem, type Problem, runProblems, runRefusedNotice } from "./messages"
import { ModelListView } from "./model-list"
import { isPicture, PictureFields } from "./picture-field"
import { PromptField, type SaveSetting, SettingFields, type SmallSetting } from "./setting-fields"
import { SizeDialog } from "./size-dialog"
import { WorkflowMenuView } from "./workflow-menu"

const isText = (setting: WorkflowSetting): setting is Extract<WorkflowSetting, { _tag: "Text" }> => setting._tag === "Text"

export function CreatePanelView({ workflow, blocker, run, notice, menu, models, pictures, onHide, onSetting, onGenerate, onCancel, onFix, onDismiss }: {
  workflow: WorkflowView
  /** Why Generate is off. */
  blocker: string | undefined
  run: Option.Option<ImageRun>
  notice: NoticeContent | undefined
  menu: ReactNode
  models: ReactNode
  /** The pictures the workflow starts from, if it takes any. */
  pictures?: ReactNode
  onHide: () => void
  onSetting: SaveSetting
  onGenerate: () => void
  onCancel: () => void
  /** Has the assistant deal with the problem, when changing the workflow could help. */
  onFix?: () => void
  onDismiss: () => void
}) {
  const prompt = workflow.draft.settings.find(isText)
  const promptField = prompt && <PromptField key={`${workflow.id}/${prompt.id}`} setting={prompt} placeholder={workflow.draft.settings.some(isPicture) ? "Describe the change…" : undefined} onSave={onSetting} />
  const active = Option.filter(run, isRunActive)
  const percent = Option.flatMap(active, ({ state }) => state._tag === "Running" ? Option.some(Math.floor(state.fraction * 100)) : Option.none())
  return <section aria-label="Create image" className="relative flex min-h-0 min-w-0 flex-[3_1_0] flex-col gap-2 overflow-hidden px-3.5 py-3 [container-type:size]">
    <div className="flex shrink-0 items-center justify-between">
      <h2 className="text-sm font-semibold">Create image</h2>
      <Button variant="ghost" size="icon-sm" aria-label="Hide Create image" onClick={onHide}><ArrowLeftIcon /></Button>
    </div>
    {menu}
    {models}
    {pictures && prompt
      // Side by side in a short window, where one above the other would push Generate out.
      ? <div className="flex max-h-[22.5rem] min-h-10 flex-1 basis-0 flex-col gap-2 [@container_(max-height:36rem)]:max-h-44 [@container_(max-height:36rem)]:flex-row">{pictures}{promptField}</div>
      : <>{pictures}{promptField}</>}
    <SettingFields key={workflow.id} settings={workflow.draft.settings.filter((setting): setting is SmallSetting => setting !== prompt && !isPicture(setting))} onSave={onSetting} />
    {notice && <div className="shrink-0 rounded-lg bg-white [@container_(max-height:27rem)]:absolute [@container_(max-height:27rem)]:inset-x-3.5 [@container_(max-height:27rem)]:bottom-14 [@container_(max-height:27rem)]:shadow-md dark:bg-slate-900">
      <ErrorNotice {...notice} actions={<>
        {onFix && <NoticeAction onClick={onFix}>Ask the assistant to fix it</NoticeAction>}
        <NoticeAction onClick={onDismiss}>Dismiss</NoticeAction>
      </>} />
    </div>}
    <div className="mt-auto flex shrink-0 flex-col gap-1">
      {blocker !== undefined && Option.isNone(active) && <p id="generate-blocker" className="truncate text-center text-xs text-slate-500 dark:text-slate-400" title={blocker}>{blocker}</p>}
      {Option.isSome(active)
        ? <Button variant="outline" size="lg" onClick={onCancel}>Cancel{Option.match(percent, { onNone: () => "", onSome: value => ` · ${value}%` })}</Button>
        : <Button size="lg" disabled={blocker !== undefined} aria-describedby={blocker === undefined ? undefined : "generate-blocker"} onClick={onGenerate}>Generate</Button>}
    </div>
  </section>
}

const refusal = <E,>(result: Result.Result<unknown, E>): Option.Option<E> => Result.isFailure(result) ? Cause.failureOption(result.cause) : Option.none()
const refusedProblem = <E,>(result: Result.Result<unknown, E>, notice: (error: E) => NoticeContent): ReadonlyArray<Problem> =>
  Option.toArray(refusal(result)).map(error => ({ cause: error, notice: notice(error) }))

/** What caused the problems the user has answered, dismissed or moved on from. Kept while the app is open, as the problems are. */
const settledCauses = Atom.keepAlive(Atom.make<ReadonlySet<unknown>>(new Set()))
/** The workflow the user last did something with. A refused action is a problem of that one only. */
export const lastActedOn = Atom.keepAlive(Atom.make<WorkflowId | null>(null))

export function CreatePanel({ workflow, workflows, connection, onSelect, onHide }: {
  workflow: WorkflowView
  workflows: ReadonlyArray<WorkflowSummary>
  connection: ComfyConnectionState
  onSelect: (id: WorkflowId) => void
  onHide: () => void
}) {
  const client = useAgentClient()
  const { id } = workflow
  const edit = useAtomSet(client.Images.EditWorkflow, { mode: "promise" })
  const editing = useAtomValue(client.Images.EditWorkflow)
  const undo = useAtomSet(client.Images.UndoWorkflow)
  const undoing = useAtomValue(client.Images.UndoWorkflow)
  const reset = useAtomSet(client.Images.ResetWorkflow)
  const resetting = useAtomValue(client.Images.ResetWorkflow)
  const rename = useAtomSet(client.Images.RenameWorkflow)
  const renaming = useAtomValue(client.Images.RenameWorkflow)
  const remove = useAtomSet(client.Images.DeleteWorkflow)
  const removing = useAtomValue(client.Images.DeleteWorkflow)
  const start = useAtomSet(client.Images.StartImageRun)
  const starting = useAtomValue(client.Images.StartImageRun)
  const cancel = useAtomSet(client.Images.CancelImageRun)
  const download = useAtomSet(client.Images.DownloadModelFile)
  const downloading = useAtomValue(client.Images.DownloadModelFile)
  const stop = useAtomSet(client.Images.CancelModelFile)
  const files = Option.getOrUndefined(Result.value(useAtomValue(client.Images.GetModelFiles({ id })).result))?.files
  const models = Option.getOrElse(Result.value(useAtomValue(client.Images.ListImageModels({})).result), () => [])
  const run = Option.flatMap(Result.value(useAtomValue(client.Images.GetImageRun({})).result), ({ run }) => run)
  const ask = useAskAssistant(id)
  const [choosing, setChoosing] = useState<string | null>(null)
  const [dealtWith, setDealtWith] = useAtom(settledCauses)
  const [actedOn, setActedOn] = useAtom(lastActedOn)
  const dealWith = (...causes: ReadonlyArray<unknown>) => setDealtWith(current => new Set([...current, ...causes]))
  const [importing, setImporting] = useState(false)
  const [viewingAll, setViewingAll] = useState(false)
  const refused = [
    ...[editing, undoing, resetting, renaming, removing].flatMap(result => refusedProblem(result, error => ({ title: "The change wasn’t saved", description: error._tag === "WorkflowEditRefused" ? error.reasons.join(" ") : "Try again." }))),
    ...refusedProblem(downloading, error => error._tag === "ModelFileRefused" ? downloadNotice(error.reason) : { title: "The download didn’t start", description: "Try again." }),
    ...refusedProblem(starting, error => error._tag === "ImageRunRefused" ? runRefusedNotice(error) : { title: "The image couldn’t be made", description: "Try again." }),
  ]
  const refusals = actedOn === id ? refused : []
  const startRefusal = actedOn === id ? Option.getOrUndefined(refusal(starting)) : undefined
  const chatIsBusy = startRefusal?._tag === "ImageRunRefused" && startRefusal.reason._tag === "ChatIsBusy"
  /** What was refused before doesn't matter once the user does something else. */
  const moveOn = () => { dealWith(...refused.map(({ cause }) => cause)); setActedOn(id) }
  // Generate waits for the last edit, so it never runs an older prompt.
  const saving = useRef<Promise<unknown>>(Promise.resolve())
  const save = (change: WorkflowEdit) => {
    moveOn()
    const saved = edit({ id, edits: [change] })
    saving.current = saved
    saved.catch(() => {})
    return saved
  }
  const saveSetting: SaveSetting = (setting, value) => save({ _tag: "SetSetting", setting, value })
  const pictures = workflow.draft.settings.filter(isPicture)
  const generate = (whenChatting: WhenChatting) => {
    moveOn()
    const last = saving.current
    saving.current = Promise.resolve()
    void last.then(() => start({ workflow: id, whenChatting }), () => {})
  }

  const connected = connection._tag === "Connected"
  const problems: ReadonlyArray<Problem> = [
    ...refusals.filter(({ cause }) => !chatIsBusy || cause !== startRefusal),
    ...(connected && workflow.problems.length > 0 ? [{ cause: workflow.problems.join(" "), notice: { title: "ComfyUI can’t run this workflow", description: workflow.problems.join(" "), fixable: true } }] : []),
    ...runProblems(run, id),
  ]
  const problem = openProblem(problems, dealtWith)

  const chosen = files?.find(file => file.id === choosing)
  const chosenRef = chosen && Option.getOrUndefined(chosen.listed)
  const chosenModel = models.find(model => model.id === chosenRef?.model)
  const list = (all: boolean) => files && files.length > 0 && <ModelListView files={files} models={models} isLocal={!connected || connection.isLocal} all={all} onViewAll={() => setViewingAll(true)}
    onDownload={({ model, size }) => { moveOn(); download({ model, size }) }} onCancel={({ model, size }) => stop({ model, size })} onChooseSize={file => setChoosing(file.id)} />
  return <>
    <CreatePanelView workflow={workflow} blocker={generateBlocker({ connected, workflow, files })} run={run} notice={problem?.notice}
      menu={<WorkflowMenuView workflow={workflow} workflows={workflows} onSelect={onSelect} onUndo={() => { moveOn(); undo({ id }) }} onReset={() => { moveOn(); reset({ id }) }}
        onImport={() => setImporting(true)} onRename={name => { moveOn(); rename({ id, name }) }} onDelete={() => { moveOn(); remove({ id }) }} />}
      models={list(false)} pictures={pictures.length > 0 && <PictureFields settings={pictures} isLocal={!connected || connection.isLocal} onSave={saveSetting} />}
      onHide={onHide} onGenerate={() => generate("Ask")} onSetting={saveSetting}
      onCancel={() => { if (Option.isSome(run)) cancel({ run: run.value.id }) }}
      onDismiss={() => dealWith(problem?.cause)}
      onFix={problem?.notice.fixable ? () => { dealWith(problem.cause); ask(`This workflow doesn’t work. Please fix it. ${problem.notice.title}. ${problem.notice.description ?? ""}`) } : undefined} />
    <Dialog open={viewingAll} onOpenChange={setViewingAll}>
      <DialogContent className="max-h-[80vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader><DialogTitle>{workflow.name}</DialogTitle></DialogHeader>
        {list(true)}
      </DialogContent>
    </Dialog>
    <AlertDialog open={chatIsBusy && !dealtWith.has(startRefusal)} onOpenChange={open => { if (!open) dealWith(startRefusal) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Your chat model is busy</AlertDialogTitle>
          <AlertDialogDescription>It’s loading or answering, and shares the graphics card with ComfyUI. Your image can wait for it, or stop it now. Chats sent after this wait for the image.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="outline" onClick={() => generate("Stop")}>Stop it</AlertDialogAction>
          <AlertDialogAction onClick={() => generate("Wait")}>Wait for it</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    {importing && <ImportDialog onClose={() => setImporting(false)} onImported={imported => { setImporting(false); onSelect(imported) }} />}
    {chosen && chosenRef && chosenModel && <SizeDialog model={chosenModel} chosen={chosenRef.size} recommended={chosenRef.recommended} gpu={connected ? connection.gpu : Option.none()} onClose={() => setChoosing(null)}
      onChoose={size => { setChoosing(null); if (size !== chosenRef.size) void save({ _tag: "SetSize", file: chosen.id, size }).catch(() => {}) }} />}
  </>
}
