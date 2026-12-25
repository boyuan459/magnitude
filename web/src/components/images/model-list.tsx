import type { ReactNode } from "react"
import { Option } from "effect"
import { ArrowSquareOutIcon, CaretDownIcon, CheckIcon, StarIcon } from "@phosphor-icons/react"
import { formatStorageSize } from "@magnitudedev/client-common"
import type { ImageModel, ModelFile, ModelSizeRef } from "@magnitudedev/sdk"
import { Button } from "../ui/button"
import { downloadFailureText } from "./messages"

export const GGUF_ADD_ON_PAGE = "https://github.com/city96/ComfyUI-GGUF#installation"
/** Rows that fit the smallest window with the ComfyUI details open. */
const SHOWN_MODELS = 4

const released = (month: string) => { const [year, number] = month.split("-"); return `Released ${Number(number)}/${year}` }
const Tag = ({ children }: { children: ReactNode }) => <span className="shrink-0 [@container_(max-width:24rem)]:hidden rounded bg-slate-100 px-1.5 text-[10.5px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">{children}</span>
const Outside = ({ href, children }: { href: string; children: ReactNode }) =>
  <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-blue-700 hover:underline focus-visible:outline-2 focus-visible:outline-blue-500 dark:text-blue-400">{children}<ArrowSquareOutIcon aria-hidden="true" /></a>

interface Actions {
  readonly onDownload: (ref: ModelSizeRef) => void
  readonly onCancel: (ref: ModelSizeRef) => void
  readonly onChooseSize: (file: ModelFile) => void
}

function ModelAction({ file, page, isLocal, onDownload, onCancel }: { file: ModelFile; page: string | undefined; isLocal: boolean } & Pick<Actions, "onDownload" | "onCancel">) {
  const { state } = file
  const ref = Option.getOrUndefined(file.listed)
  const download = (label: string) => ref === undefined ? null
    : isLocal ? <Button size="sm" onClick={() => onDownload(ref)}>{label}</Button>
    : page === undefined ? null : <Outside href={page}>Get file</Outside>
  switch (state._tag) {
    case "Ready": return <span className="inline-flex items-center gap-1 text-xs font-medium text-green-700 dark:text-green-400"><CheckIcon aria-hidden="true" />Ready</span>
    case "Unknown": return <Button size="sm" disabled>Download</Button>
    case "Missing": return download(state.keptBytes > 0 ? "Resume" : "Download")
    case "Failed": return download("Try again")
    case "Downloading": return <span className="flex items-center gap-2 text-xs tabular-nums">
      {Math.floor(state.receivedBytes / state.totalBytes * 100)}%
      {ref !== undefined && <Button variant="outline" size="sm" onClick={() => onCancel(ref)}>Stop</Button>}
    </span>
    case "NotAvailable": return <span className="text-xs text-orange-700 dark:text-orange-300">Not available here</span>
    case "NeedsAddOn": return <Outside href={GGUF_ADD_ON_PAGE}>Needs add-on</Outside>
  }
}

function ModelRow({ file, models, isLocal, ...actions }: { file: ModelFile; models: ReadonlyArray<ImageModel>; isLocal: boolean } & Actions) {
  const ref = Option.getOrUndefined(file.listed)
  const model = models.find(({ id }) => id === ref?.model)
  const size = model?.sizes.find(({ id }) => id === ref?.size)
  const { state } = file
  const facts = [
    ...(model === undefined ? ["License unknown"] : [...Option.toArray(Option.map(model.released, released)), model.license]),
    ...(state._tag === "Ready" && state.differentVersion ? ["different version than listed"] : []),
  ]
  return <div data-model-row className="flex items-center gap-2.5 border-b border-slate-200 px-2.5 py-1.5 last:border-0 [@container_(max-height:27rem)]:py-0.5 dark:border-slate-750">
    <div className="min-w-0 flex-1 leading-tight">
      <div className="flex items-center gap-1.5 text-[13px]"><span className="truncate font-semibold">{model?.name ?? file.filename}</span>{model && <Tag>{model.tag}</Tag>}</div>
      <div className="truncate text-[10.5px] text-slate-500 dark:text-slate-400">{facts.join(" · ")}</div>
      {state._tag === "Failed" ? <div className="truncate text-[11px] text-red-700 dark:text-red-300">{downloadFailureText[state.reason]}</div>
        : model && <div className="truncate text-[11px] text-slate-500 [@container_(max-height:27rem)]:hidden dark:text-slate-400" title={model.description}>{[...new Set([model.maker, model.publisher, model.description])].join(" · ")}</div>}
    </div>
    {model && size && ref && (model.sizes.length === 1
      ? <span className="w-[72px] shrink-0 px-2 text-[11.5px] leading-tight">One size<br /><span className="text-slate-500 dark:text-slate-400">{formatStorageSize(size.bytes)}</span></span>
      : <Button variant="outline" size="unstyled" aria-label={`Size of ${model.name}: ${size.label}, ${formatStorageSize(size.bytes)}`} disabled={state._tag === "Downloading"} onClick={() => actions.onChooseSize(file)}
          className="w-[72px] flex-col items-start px-2 py-0.5 text-[11.5px] leading-tight">
          <span className="flex items-center gap-1">{size.label}{ref.recommended === size.id && <StarIcon weight="fill" className="size-2.5!" aria-label="recommended" />}</span>
          <span className="flex items-center gap-1 font-normal text-slate-500 dark:text-slate-400">{formatStorageSize(size.bytes)}<CaretDownIcon className="size-2.5!" aria-hidden="true" /></span>
        </Button>)}
    <div className="flex min-w-[82px] shrink-0 justify-end"><ModelAction file={file} page={size?.page} isLocal={isLocal} {...actions} /></div>
  </div>
}

/** A workflow's model files, those that need something first. */
export function ModelListView({ files, models, isLocal, all = false, onViewAll, ...actions }: {
  files: ReadonlyArray<ModelFile>
  models: ReadonlyArray<ImageModel>
  isLocal: boolean
  /** Shows every row, for a window that can scroll. */
  all?: boolean
  onViewAll: () => void
} & Actions) {
  const ready = files.filter(({ state }) => state._tag === "Ready")
  const ordered = [...files.filter(({ state }) => state._tag !== "Ready"), ...ready]
  const shown = all || files.length <= SHOWN_MODELS ? ordered : ordered.slice(0, SHOWN_MODELS - 1)
  return <div className="flex shrink-0 flex-col gap-1.5">
    <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
      <span>Models for this workflow</span>
      <span className="flex items-center gap-3">
        {ready.length} of {files.length} ready
        {shown.length < files.length && <Button variant="link" size="unstyled" className="text-xs" onClick={onViewAll}>View all {files.length}</Button>}
      </span>
    </div>
    <div className="rounded-lg border border-slate-200 bg-slate-50 dark:border-slate-750 dark:bg-slate-900">
      {shown.map(file => <ModelRow key={file.id} file={file} models={models} isLocal={isLocal} {...actions} />)}
    </div>
  </div>
}
