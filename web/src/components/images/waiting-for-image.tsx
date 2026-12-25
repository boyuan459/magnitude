import type { ReactNode } from "react"
import { Option } from "effect"
import { Result, useAtomSet, useAtomValue } from "@effect-atom/atom-react"
import { CircleNotchIcon } from "@phosphor-icons/react"
import { useAgentClient } from "@magnitudedev/client-common"
import { type ComfyConnectionState, type ImageRun, isRunActive } from "@magnitudedev/sdk"
import { Button } from "../ui/button"

/** The run a chat request waits for: one that uses this computer's graphics card, unless the model is already at work. */
export const imageHoldingChat = ({ run, connection, answering }: { run: Option.Option<ImageRun>; connection: ComfyConnectionState | undefined; answering: boolean }): Option.Option<ImageRun> =>
  Option.filter(run, run => isRunActive(run) && !answering && connection?._tag === "Connected" && connection.isLocal)

export function WaitingForImageView({ percent, onCancel }: { percent: number; onCancel: () => void }) {
  return <div className="chat-request-status mb-2">
    <div className="chat-status-line">
      <CircleNotchIcon aria-hidden="true" className="chat-status-spinner motion-safe:animate-spin" />
      <div role="status" className="chat-status-content">
        <span className="chat-status-title chat-status-shimmer">Waiting for your image to finish</span>
        <span className="chat-status-measure">{percent}%</span>
      </div>
      <Button variant="link" size="unstyled" className="text-xs" onClick={onCancel}>Cancel image</Button>
    </div>
  </div>
}

/** Says that a chat request waits for an image; otherwise shows `children`. */
export function WaitingForImage({ answering, children }: { answering: boolean; children: ReactNode }) {
  const client = useAgentClient()
  const run = Option.flatMap(Result.value(useAtomValue(client.Images.GetImageRun({})).result), ({ run }) => run)
  const connection = Option.getOrUndefined(Result.value(useAtomValue(client.Images.GetComfyConnection({})).result))
  const cancel = useAtomSet(client.Images.CancelImageRun)
  return Option.match(imageHoldingChat({ run, connection, answering }), {
    onNone: () => children,
    onSome: ({ id, state }) => <WaitingForImageView percent={state._tag === "Running" ? Math.floor(state.fraction * 100) : state._tag === "Saving" ? 100 : 0} onCancel={() => cancel({ run: id })} />,
  })
}
