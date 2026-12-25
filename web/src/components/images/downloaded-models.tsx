import { useState } from "react"
import { Cause, Option } from "effect"
import { Result, useAtomSet, useAtomValue } from "@effect-atom/atom-react"
import { TrashIcon } from "@phosphor-icons/react"
import { formatStorageSize, useAgentClient } from "@magnitudedev/client-common"
import type { DownloadedModel, ModelSizeRef } from "@magnitudedev/sdk"
import { ErrorNotice, type NoticeContent } from "../error-notice"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog"
import { Button } from "../ui/button"
import { downloadNotice } from "./messages"

export const deleteWarning = ({ usedBy }: Pick<DownloadedModel, "usedBy">): string =>
  usedBy.length === 0
    ? "Your own ComfyUI workflows may use this file too. You can download it again."
    : `${usedBy.join(", ")} ${usedBy.length === 1 ? "needs" : "need"} it, and your own ComfyUI workflows may use it too. You can download it again.`

export function DownloadedModelsView({ models, notice, onDelete }: { models: ReadonlyArray<DownloadedModel>; notice: NoticeContent | undefined; onDelete: (ref: ModelSizeRef) => void }) {
  const [asking, setAsking] = useState<DownloadedModel | null>(null)
  if (models.length === 0) return null
  return <section aria-label="Image models" className="mt-8">
    <h2 className="mb-2 text-sm font-semibold">Image models</h2>
    {notice && <ErrorNotice {...notice} className="mb-2" />}
    <div className="rounded-lg border border-slate-200 dark:border-slate-750">
      {models.map(model => <div key={model.path} className="flex items-center gap-3 border-b border-slate-200 px-3 py-2 text-[13px] last:border-0 dark:border-slate-750">
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{model.name} <span className="font-normal text-slate-500 dark:text-slate-400">{model.label}</span></div>
          <div className="truncate text-xs text-slate-500 dark:text-slate-400" title={model.path}>{model.path}</div>
        </div>
        <span className="shrink-0 text-xs text-slate-500 dark:text-slate-400">{formatStorageSize(model.bytes)}</span>
        <Button variant="ghost" size="icon-sm" aria-label={`Delete ${model.name}, ${model.label}`} onClick={() => setAsking(model)}><TrashIcon /></Button>
      </div>)}
    </div>
    <AlertDialog open={asking !== null} onOpenChange={open => { if (!open) setAsking(null) }}>
      {asking && <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {asking.name}, {asking.label}?</AlertDialogTitle>
          <AlertDialogDescription>{deleteWarning(asking)}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => { onDelete({ model: asking.model, size: asking.size }); setAsking(null) }}>Delete</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>}
    </AlertDialog>
  </section>
}

/** The image models Magnitude downloaded into ComfyUI's folders. */
export function DownloadedImageModels() {
  const client = useAgentClient()
  const models = Option.getOrElse(Result.value(useAtomValue(client.Images.ListDownloadedImageModels({})).result), () => [])
  const remove = useAtomSet(client.Images.DeleteModelFile)
  const removing = useAtomValue(client.Images.DeleteModelFile)
  const notice: NoticeContent | undefined = Result.isFailure(removing)
    ? Option.match(Cause.failureOption(removing.cause), { onNone: () => ({ title: "The file wasn’t deleted" }), onSome: error => error._tag === "ModelFileRefused" ? downloadNotice(error.reason) : { title: "The file wasn’t deleted", description: "Try again." } })
    : undefined
  return <DownloadedModelsView models={models} notice={notice} onDelete={remove} />
}
