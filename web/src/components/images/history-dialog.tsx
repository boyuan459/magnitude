import { type ReactNode, useState } from "react"
import { Option } from "effect"
import { Result, useAtomValue } from "@effect-atom/atom-react"
import { useAgentClient } from "@magnitudedev/client-common"
import type { GeneratedImage } from "@magnitudedev/sdk"
import { ErrorNotice } from "../error-notice"
import { Button } from "../ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../ui/dialog"

export const IMAGES_PER_PAGE = 12

/** The page to show: the last one there is when images were deleted since. */
export const historyPage = (page: number, total: number): number => Math.min(page, Math.max(0, Math.ceil(total / IMAGES_PER_PAGE) - 1))

export function HistoryView({ images, total, page, renderImage, onPage, onPick }: {
  images: ReadonlyArray<GeneratedImage>
  total: number
  page: number
  renderImage: (image: GeneratedImage, className: string) => ReactNode
  onPage: (page: number) => void
  onPick: (image: GeneratedImage) => void
}) {
  const first = page * IMAGES_PER_PAGE
  return <>
    <div className="grid grid-cols-4 gap-2">
      {images.map((image, index) => <button key={image.id} type="button" aria-label={`Show image ${first + index + 1} of ${total}`} onClick={() => onPick(image)}
        className="aspect-square overflow-hidden rounded-md border-2 border-transparent outline-none hover:border-blue-400 focus-visible:border-blue-500">{renderImage(image, "size-full object-cover")}</button>)}
    </div>
    {total > IMAGES_PER_PAGE && <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
      <Button variant="outline" size="sm" disabled={page === 0} onClick={() => onPage(page - 1)}>Newer</Button>
      <span>{first + 1}–{Math.min(first + IMAGES_PER_PAGE, total)} of {total}</span>
      <Button variant="outline" size="sm" disabled={first + IMAGES_PER_PAGE >= total} onClick={() => onPage(page + 1)}>Older</Button>
    </div>}
  </>
}

/** Every saved image, newest first. Picking one shows it in the Images panel, with what can be done with it. */
export function HistoryDialog({ total, renderImage, onPick, onClose }: {
  total: number
  renderImage: (image: GeneratedImage, className: string) => ReactNode
  onPick: (image: GeneratedImage) => void
  onClose: () => void
}) {
  const client = useAgentClient()
  const [wanted, setWanted] = useState(0)
  const page = historyPage(wanted, total)
  const listed = useAtomValue(client.Images.ListImages({ offset: page * IMAGES_PER_PAGE, limit: IMAGES_PER_PAGE })).result
  const images = Option.getOrElse(Option.map(Result.value(listed), ({ images }) => images), () => [])
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="sm:max-w-lg">
      <DialogHeader><DialogTitle>All images</DialogTitle></DialogHeader>
      {Result.isFailure(listed)
        ? <ErrorNotice title="Couldn’t read your images" description="Restart Magnitude, then try again." />
        : <HistoryView images={images} total={total} page={page} renderImage={renderImage} onPage={setWanted} onPick={onPick} />}
    </DialogContent>
  </Dialog>
}
