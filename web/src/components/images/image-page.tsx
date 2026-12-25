import { Result, useAtomValue } from "@effect-atom/atom-react"
import { useAgentClient } from "@magnitudedev/client-common"
import { ErrorNotice } from "../error-notice"
import { SkeletonLine } from "../page-skeletons"
import { ComfyPanel } from "./comfy-panel"

/** The Image page fills the window and never scrolls as a whole. */
export function ImagePage() {
  const client = useAgentClient()
  const connection = useAtomValue(client.Images.GetComfyConnection({})).result
  return <div className="flex h-full min-h-0 flex-col overflow-hidden">
    <h1 className="sr-only">Image</h1>
    {Result.isSuccess(connection) ? <ComfyPanel state={connection.value} />
      : Result.isFailure(connection) ? <ErrorNotice className="m-4" title="Couldn’t read the ComfyUI connection" description="Restart Magnitude, then try again." />
      : <div className="flex h-10 items-center px-4"><SkeletonLine className="h-4 text-xs" width="160px" /></div>}
  </div>
}
