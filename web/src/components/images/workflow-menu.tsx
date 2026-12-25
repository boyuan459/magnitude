import { useState } from "react"
import { Option } from "effect"
import { type WorkflowId, type WorkflowSummary, type WorkflowView } from "@magnitudedev/sdk"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog"
import { Button } from "../ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../ui/dialog"
import { Input } from "../ui/input"
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "../ui/select"

/** The menu's own entries. None can be a workflow's ID, which has no colon. */
const IMPORT = ":import"
const RENAME = ":rename"
const DELETE = ":delete"

export function WorkflowMenuView({ workflow, workflows, onSelect, onUndo, onReset, onImport, onRename, onDelete }: {
  workflow: WorkflowView
  workflows: ReadonlyArray<WorkflowSummary>
  onSelect: (id: WorkflowId) => void
  onUndo: () => void
  onReset: () => void
  onImport: () => void
  onRename: (name: string) => void
  onDelete: () => void
}) {
  const [asking, setAsking] = useState<"reset" | "delete" | null>(null)
  const [name, setName] = useState<string | null>(null)
  const pick = (value: string | null) => {
    if (value === IMPORT) return onImport()
    if (value === RENAME) return setName(workflow.name)
    if (value === DELETE) return setAsking("delete")
    const found = workflows.find(({ id }) => id === value)
    if (found) onSelect(found.id)
  }
  return <div className="flex shrink-0 items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
    <Select value={workflow.id} onValueChange={pick}>
      <SelectTrigger aria-label="Workflow" className="min-w-0 flex-1"><SelectValue>{workflow.name}</SelectValue></SelectTrigger>
      <SelectContent>
        {workflows.map(({ id, name }) => <SelectItem key={id} value={id}>{name}</SelectItem>)}
        <SelectSeparator />
        {workflow.origin === "Imported" && <>
          <SelectItem value={RENAME}>Rename “{workflow.name}”…</SelectItem>
          <SelectItem value={DELETE}>Delete “{workflow.name}”…</SelectItem>
        </>}
        <SelectItem value={IMPORT}>Import a workflow file…</SelectItem>
      </SelectContent>
    </Select>
    {Option.isSome(workflow.lastChange) && <Button variant="link" size="unstyled" className="text-xs" title={`Undo: ${workflow.lastChange.value.summary}`} onClick={onUndo}>Undo</Button>}
    {workflow.edited && <>
      <span>Edited</span>
      <Button variant="link" size="unstyled" className="text-xs" onClick={() => setAsking("reset")}>{workflow.origin === "Default" ? "Reset to default" : "Reset to imported"}</Button>
    </>}
    <AlertDialog open={asking === "reset"} onOpenChange={open => { if (!open) setAsking(null) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Reset “{workflow.name}”?</AlertDialogTitle>
          <AlertDialogDescription>Every change to this workflow goes back, including the prompt. Undo brings them back. Your images and models stay.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep changes</AlertDialogCancel>
          <AlertDialogAction onClick={() => { setAsking(null); onReset() }}>Reset</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={asking === "delete"} onOpenChange={open => { if (!open) setAsking(null) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete “{workflow.name}”?</AlertDialogTitle>
          <AlertDialogDescription>This can’t be undone. Your images and models stay, and so does the file you imported.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => { setAsking(null); onDelete() }}>Delete</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <Dialog open={name !== null} onOpenChange={open => { if (!open) setName(null) }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle>Rename workflow</DialogTitle></DialogHeader>
        <form className="flex gap-2" onSubmit={event => { event.preventDefault(); if (name?.trim()) onRename(name.trim()); setName(null) }}>
          <Input aria-label="Workflow name" autoFocus maxLength={80} value={name ?? ""} onChange={event => setName(event.target.value)} />
          <Button type="submit" disabled={!name?.trim()}>Rename</Button>
        </form>
      </DialogContent>
    </Dialog>
  </div>
}
