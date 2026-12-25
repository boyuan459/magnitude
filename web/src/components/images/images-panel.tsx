import { type ReactNode, useMemo, useState } from "react"
import { Cause, Encoding, Option } from "effect"
import { Result, useAtomSet, useAtomValue } from "@effect-atom/atom-react"
import { useAgentClient } from "@magnitudedev/client-common"
import { type GeneratedImage, type ImageId, isRunActive, type WorkflowDraft, type WorkflowEdit, type WorkflowId } from "@magnitudedev/sdk"
import { ErrorNotice, type NoticeContent } from "../error-notice"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog"
import { Button } from "../ui/button"
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog"
import { Progress } from "../ui/progress"
import { ASSISTANT_BUTTON_SPACE } from "./assistant-window"
import { lastActedOn } from "./create-panel"
import { HistoryDialog } from "./history-dialog"

/** The images made together with the newest one. */
export const latestRun = (images: ReadonlyArray<GeneratedImage>): ReadonlyArray<GeneratedImage> => images.filter(({ run }) => run === images[0]?.run)

/** An earlier image to show, and the newest one when it was picked. */
interface Picked { readonly image: GeneratedImage; readonly newest: ImageId | undefined }

/** The picked earlier image until a newer one is made, otherwise the newest run's. */
export const shownImages = (images: ReadonlyArray<GeneratedImage>, picked: Picked | null): ReadonlyArray<GeneratedImage> =>
  picked !== null && picked.newest === images[0]?.id ? [picked.image] : latestRun(images)

/** The edits that give a workflow an image's settings, seed and model sizes, as far as it still has them. */
export const settingsToReuse = (image: GeneratedImage, current: WorkflowDraft): ReadonlyArray<WorkflowEdit> => [
  ...image.draft.settings.filter(setting => current.settings.some(({ id, _tag }) => id === setting.id && _tag === setting._tag))
    .map((setting): WorkflowEdit => ({ _tag: "SetSetting", setting: setting.id, value: setting._tag === "Seed" ? image.seed : setting.value })),
  ...image.draft.files.flatMap((file): ReadonlyArray<WorkflowEdit> => file._tag === "Listed" && current.files.some(({ id }) => id === file.id) ? [{ _tag: "SetModel", file: file.id, model: file.model, size: file.size }] : []),
]

export function ImagesPanelView({ images, total, selected, progress, notice, earlier, renderImage, actions, onSelect, onOpen, onViewAll }: {
  images: ReadonlyArray<GeneratedImage>
  total: number
  selected: GeneratedImage | undefined
  /** How far the image being made is, from 0 to 1. */
  progress: Option.Option<number>
  notice: NoticeContent | undefined
  /** Whether an earlier image is shown instead of the newest. */
  earlier: boolean
  renderImage: (image: GeneratedImage, className: string) => ReactNode
  onSelect: (id: ImageId) => void
  onOpen: () => void
  onViewAll: () => void
  actions: ReactNode
}) {
  return <section aria-label="Images" className="flex min-h-0 min-w-0 flex-[2_1_0] flex-col gap-2 overflow-hidden px-3.5 py-3">
    <div className="flex h-7 shrink-0 items-center justify-between gap-2">
      <h2 className="text-sm font-semibold">Images</h2>
      <span className="flex min-w-0 items-center gap-2 text-xs text-slate-500 dark:text-slate-400"><span className="truncate">{Option.isSome(progress) ? "Making images…" : total === 0 ? "No images yet" : earlier ? "Earlier image" : images.length === 1 ? "Latest image" : `Latest ${images.length} images`}</span>
        {total > images.length && <Button variant="link" size="unstyled" className="shrink-0 text-xs" onClick={onViewAll}>View all</Button>}
      </span>
    </div>
    {notice && <ErrorNotice {...notice} className="shrink-0" />}
    {Option.isSome(progress) && <Progress aria-label="Image progress" value={progress.value * 100} className="shrink-0" />}
    {selected === undefined
      ? <div className="flex min-h-0 flex-1 items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 text-center text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">Your images will appear here</div>
      : <>
        <button type="button" aria-label="Enlarge the image" onClick={onOpen} className="flex min-h-0 flex-1 cursor-zoom-in items-center justify-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-blue-500">{renderImage(selected, "max-h-full max-w-full rounded-lg object-contain")}</button>
        {images.length > 1 && <div className="flex h-11 shrink-0 gap-1.5 overflow-hidden">
          {images.map((image, index) => <button key={image.id} type="button" aria-label={`Image ${index + 1} of ${images.length}`} aria-pressed={image.id === selected.id} onClick={() => onSelect(image.id)}
            className="min-w-0 max-w-11 flex-1 overflow-hidden rounded-md border-2 border-transparent outline-none focus-visible:border-blue-400 aria-pressed:border-blue-500">{renderImage(image, "size-full object-cover")}</button>)}
        </div>}
        {actions}
      </>}
  </section>
}

const useImageSource = (id: ImageId): string | undefined => {
  const client = useAgentClient()
  const content = Option.getOrUndefined(Result.value(useAtomValue(client.Images.GetImage({ id })).result))
  return useMemo(() => content && `data:${content.mediaType};base64,${Encoding.encodeBase64(content.bytes)}`, [content])
}
const promptOf = ({ draft }: GeneratedImage) => draft.settings.flatMap(setting => setting._tag === "Text" ? [setting.value] : [])[0] || "Generated image"

export function StoredImage({ image, className }: { image: GeneratedImage; className: string }) {
  const source = useImageSource(image.id)
  return source === undefined ? <span className={`${className} bg-slate-100 dark:bg-slate-850`} /> : <img src={source} alt={promptOf(image)} className={className} />
}

export function ImageActionsView({ source, filename, onReuse, onDelete }: { source: string | undefined; filename: string; onReuse: (() => void) | undefined; onDelete: () => void }) {
  const [asking, setAsking] = useState(false)
  return <div className={`flex min-h-9 shrink-0 flex-wrap content-center items-center gap-x-4 gap-y-1 ${ASSISTANT_BUTTON_SPACE}`}>
    <a href={source} download={filename} className="text-xs font-medium text-slate-850 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-blue-500 dark:text-slate-200">Save</a>
    <Button variant="link" size="unstyled" className="text-xs" disabled={onReuse === undefined} onClick={onReuse}>Use these settings</Button>
    <Button variant="link" size="unstyled" className="text-xs" onClick={() => setAsking(true)}>Delete</Button>
    <AlertDialog open={asking} onOpenChange={setAsking}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this image?</AlertDialogTitle>
          <AlertDialogDescription>It’s removed from Magnitude. ComfyUI keeps its own copy in its output folder.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => { setAsking(false); onDelete() }}>Delete</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}

export function ImageActions({ image, onSelectWorkflow, onDelete }: { image: GeneratedImage; onSelectWorkflow: (id: WorkflowId) => void; onDelete: () => void }) {
  const client = useAgentClient()
  const source = useImageSource(image.id)
  const workflow = Option.getOrUndefined(Result.value(useAtomValue(client.Images.GetWorkflow({ id: image.workflow.id })).result))
  const edit = useAtomSet(client.Images.EditWorkflow)
  const actOn = useAtomSet(lastActedOn)
  const remove = useAtomSet(client.Images.DeleteImage)
  const extension = /^data:image\/(\w+)/.exec(source ?? "")?.[1]?.replace("jpeg", "jpg") ?? "png"
  const reuse = workflow && (() => {
    onSelectWorkflow(workflow.id)
    const [first, ...rest] = settingsToReuse(image, workflow.draft)
    actOn(workflow.id)
    if (first !== undefined) edit({ id: workflow.id, edits: [first, ...rest] })
  })
  return <ImageActionsView source={source} filename={`magnitude-${image.id}.${extension}`} onReuse={reuse} onDelete={() => { onDelete(); remove({ id: image.id }) }} />
}

export function ImagesPanel({ onSelectWorkflow }: { onSelectWorkflow: (id: WorkflowId) => void }) {
  const client = useAgentClient()
  const listed = useAtomValue(client.Images.ListImages({ offset: 0, limit: 24 })).result
  const removing = useAtomValue(client.Images.DeleteImage)
  const run = Option.flatMap(Result.value(useAtomValue(client.Images.GetImageRun({})).result), ({ run }) => run)
  const [chosen, setChosen] = useState<ImageId | null>(null)
  const [enlarged, setEnlarged] = useState(false)
  const [picked, setPicked] = useState<Picked | null>(null)
  const [viewingAll, setViewingAll] = useState(false)
  const page = Option.getOrElse(Result.value(listed), () => ({ images: [], total: 0 }))
  const images = shownImages(page.images, picked)
  const selected = images.find(({ id }) => id === chosen) ?? images[0]
  const progress = Option.map(Option.filter(run, isRunActive), ({ state }) => state._tag === "Running" ? state.fraction : state._tag === "Saving" ? 1 : 0)
  const notice: NoticeContent | undefined =
    Result.isFailure(listed) ? { title: "Couldn’t read your images", description: "Restart Magnitude, then try again." }
    : Result.isFailure(removing) && Option.exists(Cause.failureOption(removing.cause), ({ _tag }) => _tag !== "ImageNotFound") ? { title: "The image wasn’t deleted", description: "Try again." }
    : undefined
  return <>
    <ImagesPanelView images={images} total={page.total} selected={selected} progress={progress} notice={notice} earlier={selected !== undefined && selected.run !== page.images[0]?.run}
      renderImage={(image, className) => <StoredImage image={image} className={className} />}
      actions={selected && <ImageActions key={selected.id} image={selected} onSelectWorkflow={onSelectWorkflow} onDelete={() => setPicked(null)} />}
      onSelect={setChosen} onOpen={() => setEnlarged(true)} onViewAll={() => setViewingAll(true)} />
    {viewingAll && <HistoryDialog total={page.total} renderImage={(image, className) => <StoredImage image={image} className={className} />} onClose={() => setViewingAll(false)}
      onPick={image => { setPicked(image.run === page.images[0]?.run ? null : { image, newest: page.images[0]?.id }); setChosen(image.id); setViewingAll(false) }} />}
    {selected && <Dialog open={enlarged} onOpenChange={setEnlarged}>
      <DialogContent className="flex h-[90vh] max-w-[90vw] items-center justify-center p-3 sm:max-w-[90vw]" onClick={() => setEnlarged(false)}>
        <DialogTitle className="sr-only">{promptOf(selected)}</DialogTitle>
        <StoredImage image={selected} className="max-h-full max-w-full object-contain" />
      </DialogContent>
    </Dialog>}
  </>
}
