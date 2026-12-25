import { type ReactNode, useMemo, useState } from "react"
import { Cause, Encoding, Exit, Option } from "effect"
import { Result, useAtomSet, useAtomValue } from "@effect-atom/atom-react"
import { useAgentClient } from "@magnitudedev/client-common"
import type { GeneratedImage, PictureId, PictureSource, WorkflowSetting } from "@magnitudedev/sdk"
import { ErrorNotice, type NoticeContent } from "../error-notice"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../ui/dialog"
import { IMAGES_PER_PAGE } from "./history-dialog"
import { StoredImage } from "./images-panel"
import { pictureNotice } from "./messages"
import type { SaveSetting } from "./setting-fields"

export type PictureSetting = Extract<WorkflowSetting, { _tag: "Image" }>
export const isPicture = (setting: WorkflowSetting): setting is PictureSetting => setting._tag === "Image"

export function PictureFieldView({ label, chosen, preview, onOpen }: { label: string; chosen: boolean; preview: ReactNode; onOpen: () => void }) {
  return <button type="button" aria-label={chosen ? `${label}: change it` : `${label}: choose one`} onClick={onOpen}
    className="flex min-h-0 min-w-0 flex-1 cursor-pointer items-center justify-center overflow-hidden rounded-md border border-dashed border-slate-300 bg-slate-50 p-1 text-[13px] text-slate-600 outline-none hover:border-slate-400 focus-visible:border-blue-500 focus-visible:ring-2 focus-visible:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
    {chosen ? preview : "Choose a picture"}
  </button>
}

export function PicturePickerView({ images, isLocal, busy, notice, renderImage, onFile, onImage }: {
  images: ReadonlyArray<GeneratedImage>
  isLocal: boolean
  busy: boolean
  notice: NoticeContent | undefined
  renderImage: (image: GeneratedImage, className: string) => ReactNode
  onFile: (file: File) => void
  onImage: (image: GeneratedImage) => void
}) {
  return <div className="flex flex-col gap-3 text-[13px]">
    <input type="file" accept="image/png,image/jpeg,image/webp" aria-label="Picture file" disabled={busy}
      onChange={({ target }) => { const file = target.files?.[0]; if (file !== undefined) onFile(file); target.value = "" }}
      className="text-xs file:mr-3 file:h-8 file:cursor-pointer file:rounded-md file:border file:border-solid file:border-slate-300 file:bg-transparent file:px-3 file:font-medium file:text-slate-900 dark:file:border-slate-700 dark:file:text-slate-100" />
    {notice && <ErrorNotice {...notice} />}
    {images.length > 0 && <>
      <p className="text-slate-600 dark:text-slate-300">Or use one of your latest images</p>
      <div className="grid grid-cols-4 gap-2">
        {images.map((image, index) => <button key={image.id} type="button" aria-label={`Use image ${index + 1}`} disabled={busy} onClick={() => onImage(image)}
          className="aspect-square overflow-hidden rounded-md border-2 border-transparent outline-none hover:border-blue-400 focus-visible:border-blue-500">{renderImage(image, "size-full object-cover")}</button>)}
      </div>
    </>}
    {!isLocal && <p className="text-xs text-slate-500 dark:text-slate-400">Your ComfyUI is on another computer. Generating sends the picture there, and it stays until ComfyUI next starts.</p>}
  </div>
}

function Preview({ id }: { id: PictureId }) {
  const result = useAtomValue(useAgentClient().Images.GetPicture({ id })).result
  const content = Option.getOrUndefined(Result.value(result))
  const source = useMemo(() => content && `data:${content.mediaType};base64,${Encoding.encodeBase64(content.bytes)}`, [content])
  return source !== undefined ? <img src={source} alt="" className="max-h-full max-w-full rounded object-contain" />
    : <span>{Result.isFailure(result) ? "The picture is gone. Choose another." : ""}</span>
}

function PicturePicker({ setting, isLocal, onSave, onClose }: { setting: PictureSetting; isLocal: boolean; onSave: SaveSetting; onClose: () => void }) {
  const client = useAgentClient()
  const add = useAtomSet(client.Images.AddPicture, { mode: "promiseExit" })
  const page = Option.getOrUndefined(Result.value(useAtomValue(client.Images.ListImages({ offset: 0, limit: IMAGES_PER_PAGE })).result))
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<NoticeContent | undefined>(undefined)
  const use = async (read: () => Promise<PictureSource>) => {
    setBusy(true)
    setNotice(undefined)
    const from = await read().catch(() => null)
    const added = from === null ? null : await add({ from })
    setBusy(false)
    if (added !== null && Exit.isSuccess(added)) {
      onClose()
      return void onSave(setting.id, added.value.id).catch(() => {})
    }
    setNotice(pictureNotice(Option.filter(added === null ? Option.none() : Cause.failureOption(added.cause), error => error._tag === "PictureRefused" || error._tag === "ImageNotFound")))
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="max-h-[80vh] overflow-y-auto sm:max-w-md">
      <DialogHeader><DialogTitle>Choose a picture</DialogTitle></DialogHeader>
      <PicturePickerView images={page?.images ?? []} isLocal={isLocal} busy={busy} notice={notice}
        renderImage={(image, className) => <StoredImage image={image} className={className} />}
        onFile={file => void use(async () => ({ _tag: "File", bytes: new Uint8Array(await file.arrayBuffer()) }))}
        onImage={image => void use(async () => ({ _tag: "Image", id: image.id }))} />
    </DialogContent>
  </Dialog>
}

/** The pictures a workflow starts from, side by side. */
export function PictureFields({ settings, isLocal, onSave }: { settings: ReadonlyArray<PictureSetting>; isLocal: boolean; onSave: SaveSetting }) {
  const [open, setOpen] = useState<string | null>(null)
  const picking = settings.find(({ id }) => id === open)
  return <div className="flex max-h-44 min-h-10 min-w-0 flex-1 basis-0 gap-2">
    {settings.map(setting => <PictureFieldView key={setting.id} label={setting.label} chosen={setting.value !== null} preview={setting.value && <Preview id={setting.value} />} onOpen={() => setOpen(setting.id)} />)}
    {picking && <PicturePicker setting={picking} isLocal={isLocal} onSave={onSave} onClose={() => setOpen(null)} />}
  </div>
}
