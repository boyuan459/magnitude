import { useState } from "react"
import { Option } from "effect"
import { type WorkflowId, type WorkflowSummary, type WorkflowView } from "@magnitudedev/sdk"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog"
import { Button } from "../ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select"

export function WorkflowMenuView({ workflow, workflows, onSelect, onUndo, onReset }: {
  workflow: WorkflowView
  workflows: ReadonlyArray<WorkflowSummary>
  onSelect: (id: WorkflowId) => void
  onUndo: () => void
  onReset: () => void
}) {
  const [asking, setAsking] = useState(false)
  return <div className="flex shrink-0 items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
    <Select value={workflow.id} onValueChange={next => { const found = workflows.find(({ id }) => id === next); if (found) onSelect(found.id) }}>
      <SelectTrigger aria-label="Workflow" className="min-w-0 flex-1"><SelectValue>{workflow.name}</SelectValue></SelectTrigger>
      <SelectContent>{workflows.map(({ id, name }) => <SelectItem key={id} value={id}>{name}</SelectItem>)}</SelectContent>
    </Select>
    {Option.isSome(workflow.lastChange) && <Button variant="link" size="unstyled" className="text-xs" title={`Undo: ${workflow.lastChange.value.summary}`} onClick={onUndo}>Undo</Button>}
    {workflow.edited && <>
      <span>Edited</span>
      <Button variant="link" size="unstyled" className="text-xs" onClick={() => setAsking(true)}>{workflow.origin === "Default" ? "Reset to default" : "Reset to imported"}</Button>
    </>}
    <AlertDialog open={asking} onOpenChange={setAsking}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Reset “{workflow.name}”?</AlertDialogTitle>
          <AlertDialogDescription>Every change to this workflow goes back, including the prompt. Undo brings them back. Your images and models stay.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep changes</AlertDialogCancel>
          <AlertDialogAction onClick={() => { setAsking(false); onReset() }}>Reset</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}
