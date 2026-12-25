import { Option } from "effect"
import { Atom, Result, useAtom, useAtomValue } from "@effect-atom/atom-react"
import { ArrowRightIcon } from "@phosphor-icons/react"
import { useAgentClient } from "@magnitudedev/client-common"
import type { ComfyConnectionState, WorkflowId, WorkflowSummary } from "@magnitudedev/sdk"
import { ErrorNotice } from "../error-notice"
import { SkeletonLine } from "../page-skeletons"
import { Button } from "../ui/button"
import { Assistant } from "./assistant-window"
import { ComfyPanel } from "./comfy-panel"
import { CreatePanel } from "./create-panel"
import { ImagesPanel } from "./images-panel"

/** Kept while the app is open, so the page looks the same after visiting another. */
const selectedWorkflow = Atom.keepAlive(Atom.make<WorkflowId | null>(null))
const createHidden = Atom.keepAlive(Atom.make(false))

const Loading = () => <div className="flex h-10 items-center px-4"><SkeletonLine className="h-4 text-xs" width="160px" /></div>

function Create({ id, workflows, connection, onSelect, onHide }: { id: WorkflowId; workflows: ReadonlyArray<WorkflowSummary>; connection: ComfyConnectionState; onSelect: (id: WorkflowId) => void; onHide: () => void }) {
  const client = useAgentClient()
  const workflow = useAtomValue(client.Images.GetWorkflow({ id })).result
  return Option.match(Result.value(workflow), {
    onSome: value => <CreatePanel key={id} workflow={value} workflows={workflows} connection={connection} onSelect={onSelect} onHide={onHide} />,
    onNone: () => <div className="flex-[3_1_0]">{Result.isFailure(workflow) ? <ErrorNotice className="m-4" title="Couldn’t read this workflow" description="Restart Magnitude, then try again." /> : <Loading />}</div>,
  })
}

/** The Image page fills the window and never scrolls as a whole. */
export function ImagePage() {
  const client = useAgentClient()
  const connection = useAtomValue(client.Images.GetComfyConnection({})).result
  const workflows = Option.getOrElse(Result.value(useAtomValue(client.Images.ListWorkflows({})).result), () => [])
  const [chosen, choose] = useAtom(selectedWorkflow)
  const [hidden, setHidden] = useAtom(createHidden)
  // A deleted workflow gives way to the first.
  const current = workflows.find(({ id }) => id === chosen) ?? workflows[0]
  return <div className="relative flex h-full min-h-0 flex-col overflow-hidden">
    <h1 className="sr-only">Image</h1>
    {Result.isSuccess(connection) ? <>
      <ComfyPanel state={connection.value} />
      <div className="flex min-h-0 flex-1 divide-x divide-slate-200 dark:divide-slate-750">
        {hidden
          ? <div className="shrink-0 p-2"><Button variant="ghost" size="icon-sm" aria-label="Show Create image" onClick={() => setHidden(false)}><ArrowRightIcon /></Button></div>
          : current && <Create id={current.id} workflows={workflows} connection={connection.value} onSelect={choose} onHide={() => setHidden(true)} />}
        <ImagesPanel onSelectWorkflow={id => { choose(id); setHidden(false) }} />
      </div>
      {current && <Assistant id={current.id} name={current.name} />}
    </>
      : Result.isFailure(connection) ? <ErrorNotice className="m-4" title="Couldn’t read the ComfyUI connection" description="Restart Magnitude, then try again." />
      : <Loading />}
  </div>
}
