import { useState } from "react"
import { Cause, Exit, Option } from "effect"
import { useAtomSet } from "@effect-atom/atom-react"
import { useAgentClient } from "@magnitudedev/client-common"
import type { WorkflowId } from "@magnitudedev/sdk"
import { ErrorNotice, type NoticeContent } from "../error-notice"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../ui/dialog"
import { importFaultNotice } from "./messages"

export const workflowNameOf = (filename: string): string => filename.replace(/\.json$/i, "").trim().slice(0, 80).trim() || "Imported workflow"

export function ImportView({ notice, busy, onFile }: { notice: NoticeContent | undefined; busy: boolean; onFile: (file: File) => void }) {
  return <div className="flex flex-col gap-3 text-[13px]">
    <p className="text-slate-600 dark:text-slate-300">Choose a workflow file in ComfyUI’s API format. Magnitude checks that your ComfyUI can run it, and uses only model files it offers or that ComfyUI already has.</p>
    <input type="file" accept=".json,application/json" aria-label="Workflow file" disabled={busy}
      onChange={({ target }) => { const file = target.files?.[0]; if (file !== undefined) onFile(file); target.value = "" }}
      className="text-xs file:mr-3 file:h-8 file:cursor-pointer file:rounded-md file:border file:border-solid file:border-slate-300 file:bg-transparent file:px-3 file:font-medium file:text-slate-900 dark:file:border-slate-700 dark:file:text-slate-100" />
    {notice && <ErrorNotice {...notice} />}
  </div>
}

export function ImportDialog({ onImported, onClose }: { onImported: (id: WorkflowId) => void; onClose: () => void }) {
  const send = useAtomSet(useAgentClient().Images.ImportWorkflow, { mode: "promiseExit" })
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<NoticeContent | undefined>(undefined)
  const read = async (file: File) => {
    setBusy(true)
    setNotice(undefined)
    const text = await file.text().catch(() => null)
    const result = text === null ? null : await send({ name: workflowNameOf(file.name), text })
    setBusy(false)
    if (result !== null && Exit.isSuccess(result)) return onImported(result.value.id)
    setNotice(Option.match(result === null ? Option.none() : Cause.failureOption(result.cause), {
      onNone: () => ({ title: "The file couldn’t be read", description: "Try again." }),
      onSome: error => error._tag === "WorkflowImportRefused" ? importFaultNotice(error.reason)
        : error._tag === "WorkflowEditRefused" ? { title: "ComfyUI can’t run this workflow", description: error.reasons.join(" ") }
        : { title: "The workflow wasn’t saved", description: "Try again." },
    }))
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="max-h-[80vh] overflow-y-auto sm:max-w-md">
      <DialogHeader><DialogTitle>Import a workflow file</DialogTitle></DialogHeader>
      <ImportView notice={notice} busy={busy} onFile={file => void read(file)} />
    </DialogContent>
  </Dialog>
}
