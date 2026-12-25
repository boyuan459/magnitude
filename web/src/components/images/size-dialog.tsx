import { Option } from "effect"
import { ArrowSquareOutIcon, StarIcon } from "@phosphor-icons/react"
import { formatMemoryCapacity, formatStorageSize } from "@magnitudedev/client-common"
import type { ComfyGpu, ImageModel, ImageModelSize, ModelFit } from "@magnitudedev/sdk"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog"
import { GGUF_ADD_ON_PAGE } from "./model-list"

const fitText: Readonly<Record<ModelFit, string>> = { Fits: "Fits", Tight: "Tight", TooLarge: "Too large" }
const noteOf = ({ fit, needsAddOn }: ImageModelSize) => [...Option.toArray(Option.map(fit, value => fitText[value])), ...(needsAddOn ? ["needs add-on"] : [])].join(" · ")

export function SizeDialog({ model, chosen, recommended, gpu, onChoose, onClose }: {
  model: ImageModel
  chosen: string
  recommended: string
  gpu: Option.Option<ComfyGpu>
  onChoose: (size: string) => void
  onClose: () => void
}) {
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>Choose a size: {model.name}</DialogTitle>
        <DialogDescription>{Option.match(gpu, { onNone: () => "Smaller sizes need less memory and lose some quality.", onSome: ({ name, vramBytes }) => `Your graphics card: ${name}, ${formatMemoryCapacity(vramBytes)}. The star marks the size recommended for it.` })}</DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-1.5">
        {model.sizes.map(size => <button key={size.id} type="button" disabled={size.needsAddOn} aria-pressed={size.id === chosen} onClick={() => onChoose(size.id)}
          className="grid grid-cols-[5rem_4.5rem_1fr_auto] items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-left text-[13px] outline-none hover:bg-slate-100 focus-visible:border-blue-500 disabled:pointer-events-none disabled:opacity-60 aria-pressed:border-blue-600 dark:border-slate-700 dark:hover:bg-slate-750 dark:aria-pressed:border-blue-500">
          <span className="flex items-center gap-1 font-semibold">{size.label}{size.id === recommended && <StarIcon weight="fill" className="size-3" aria-label="recommended" />}</span>
          <span className="text-slate-500 dark:text-slate-400">{formatStorageSize(size.bytes)}</span>
          <span className="text-slate-500 dark:text-slate-400">{size.quality}</span>
          <span className="text-xs text-slate-500 dark:text-slate-400">{noteOf(size)}</span>
        </button>)}
      </div>
      {model.sizes.some(({ needsAddOn }) => needsAddOn) && <p className="text-xs text-slate-500 dark:text-slate-400">
        Q sizes need the ComfyUI-GGUF add-on. Install it, restart ComfyUI, then press Connect.{" "}
        <a href={GGUF_ADD_ON_PAGE} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-blue-700 hover:underline dark:text-blue-400">How to install it<ArrowSquareOutIcon aria-hidden="true" /></a>
      </p>}
    </DialogContent>
  </Dialog>
}
