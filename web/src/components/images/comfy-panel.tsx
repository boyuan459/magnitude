import { useState } from "react"
import { Cause, Option } from "effect"
import { Result, useAtomSet, useAtomValue } from "@effect-atom/atom-react"
import { ArrowDownIcon, ArrowUpIcon, ArrowSquareOutIcon } from "@phosphor-icons/react"
import { formatMemoryCapacity, useAgentClient } from "@magnitudedev/client-common"
import type { ComfyConnectionState, ComfyDisconnection } from "@magnitudedev/sdk"
import { Button } from "../ui/button"
import { Input } from "../ui/input"
import { ErrorNotice, type NoticeContent } from "../error-notice"
import { FolderPicker, choosePath, useNativeOpenPath } from "../folder-picker"

const COMFY_DOWNLOAD_PAGE = "https://www.comfy.org/download"

/** What the last try at connecting found, and what to check; nothing before the first try. */
export const comfyDisconnectionNotice = (reason: ComfyDisconnection): NoticeContent | undefined => {
  switch (reason) {
    case "NeverConnected": return undefined
    case "ComfyUnreachable": return { title: "ComfyUI isn’t answering", description: "Start ComfyUI and check that the address matches the one it shows, then connect again." }
    case "NotComfyUI": return { title: "This address isn’t ComfyUI", description: "Another program answered there. Check the address and port that ComfyUI shows." }
    case "ComfyTimedOut": return { title: "ComfyUI took too long to answer", description: "It may be starting or busy. Wait a moment, then connect again." }
  }
}

export function ComfyPanelView({ state, open, busy, notice, onToggle, onConnect, onReset, onChangeFolder }: {
  state: ComfyConnectionState
  open: boolean
  busy: boolean
  notice: NoticeContent | undefined
  onToggle: () => void
  onConnect: (address: string) => void
  onReset: () => void
  onChangeFolder: () => void
}) {
  const connected = state._tag === "Connected"
  const shown = notice ?? (connected ? undefined : comfyDisconnectionNotice(state.reason))
  return <section aria-label="ComfyUI" className="shrink-0 border-b border-slate-200 pr-3 pl-[var(--bar-inset,1rem)] dark:border-slate-750">
    <div className="flex h-10 items-center gap-2 text-[13px]">
      <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${connected ? "bg-green-500" : "bg-slate-400"}`} />
      <span className="font-semibold">ComfyUI</span>
      <span className="min-w-0 truncate text-slate-500 dark:text-slate-400">{busy ? "Connecting…" : connected ? "Connected" : "Not connected"}</span>
      <Button variant="ghost" size="icon-sm" className="ml-auto" aria-expanded={open} aria-label={open ? "Hide ComfyUI details" : "Show ComfyUI details"} onClick={onToggle}>
        {open ? <ArrowUpIcon /> : <ArrowDownIcon />}
      </Button>
    </div>
    {open && <div className="space-y-2 pb-3">
      <form className="flex items-center gap-2" onSubmit={event => { event.preventDefault(); onConnect(String(new FormData(event.currentTarget).get("address") ?? "")) }}>
        <Input key={state.address} name="address" aria-label="ComfyUI address" defaultValue={state.address} spellCheck={false} autoComplete="off" className="min-w-0 flex-1" />
        <Button type="submit" size="sm" disabled={busy}>{busy ? "Connecting…" : "Connect"}</Button>
      </form>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
        <Button variant="link" size="unstyled" className="text-xs" disabled={busy} onClick={onReset}>Reset to default address</Button>
        <a href={COMFY_DOWNLOAD_PAGE} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-blue-700 hover:underline focus-visible:outline-2 focus-visible:outline-blue-500 dark:text-blue-400">Get ComfyUI<ArrowSquareOutIcon aria-hidden="true" /></a>
        {connected && <span>ComfyUI {state.version} · {Option.match(state.gpu, { onNone: () => "No supported graphics card", onSome: gpu => `${gpu.name}, ${formatMemoryCapacity(gpu.vramBytes)}` })}</span>}
      </div>
      {connected && state.isLocal && <div className="flex min-w-0 items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
        <span className="shrink-0">Models folder</span>
        {Option.isSome(state.modelsFolder)
          ? <span className="min-w-0 truncate text-slate-900 dark:text-slate-200" title={state.modelsFolder.value.path}>{state.modelsFolder.value.path}</span>
          : <span className="text-slate-900 dark:text-slate-200">Choose where ComfyUI keeps its models</span>}
        <Button variant="link" size="unstyled" className="shrink-0 text-xs" onClick={onChangeFolder}>Change…</Button>
      </div>}
      {connected && !state.isLocal && <p className="text-xs text-orange-700 dark:text-orange-300">ComfyUI is on another computer. It has no login, so use it only on a network you trust.</p>}
      {shown && !busy && <ErrorNotice {...shown} severity="warning" />}
    </div>}
  </section>
}

/** The connection as a strip across the Image page: open until ComfyUI is connected, then folded, unless the user chose otherwise. */
export function ComfyPanel({ state }: { state: ComfyConnectionState }) {
  const client = useAgentClient()
  const connect = useAtomSet(client.Images.ConnectComfy)
  const connecting = useAtomValue(client.Images.ConnectComfy)
  const reset = useAtomSet(client.Images.ResetComfyAddress)
  const resetting = useAtomValue(client.Images.ResetComfyAddress)
  const setFolder = useAtomSet(client.Images.SetComfyModelsFolder)
  const folder = useAtomValue(client.Images.SetComfyModelsFolder)
  const [choice, setChoice] = useState<{ readonly during: ComfyConnectionState["_tag"]; readonly open: boolean } | null>(null)
  const [choosing, setChoosing] = useState(false)
  const native = useNativeOpenPath()
  // A choice lasts while the connection stays as it was, so losing ComfyUI opens the panel again.
  const open = choice?.during === state._tag ? choice.open : state._tag === "NotConnected"
  const initialPath = state._tag === "Connected" ? Option.map(state.modelsFolder, ({ path }) => path) : Option.none()
  const chooseFolder = choosePath(native, { title: "Choose ComfyUI’s models folder", defaultPath: initialPath }, path => setFolder({ path }), () => setChoosing(true))
  const notice: NoticeContent | undefined =
    Result.isFailure(connecting) ? Option.match(Cause.failureOption(connecting.cause), {
      onNone: () => ({ title: "Couldn’t connect" }),
      onSome: error => error._tag === "InvalidComfyAddress"
        ? { title: "This isn’t a web address", description: "Enter it as ComfyUI shows it, such as http://127.0.0.1:8188." }
        : { title: "Couldn’t save the address", description: "Try again." },
    })
    : Result.isFailure(folder) ? Option.match(Cause.failureOption(folder.cause), {
      onNone: () => ({ title: "The models folder wasn’t changed" }),
      onSome: error => error._tag === "ComfyFolderUnusable"
        ? { title: "The models folder wasn’t changed", description: error.reason === "NotFound" ? `${error.path} isn’t a folder.` : `Magnitude can’t write to ${error.path}.` }
        : { title: "The models folder wasn’t changed", description: "Try again." },
    })
    : undefined
  return <>
    <ComfyPanelView state={state} open={open} busy={connecting.waiting || resetting.waiting} notice={notice}
      onToggle={() => setChoice({ during: state._tag, open: !open })} onConnect={address => connect({ address })} onReset={() => reset({})} onChangeFolder={chooseFolder} />
    <FolderPicker open={choosing} onOpenChange={setChoosing} initialPath={initialPath} title="Choose ComfyUI’s models folder"
      description="The folder that holds vae, diffusion_models and ComfyUI’s other kinds of model." confirmLabel="Use this folder" onChoose={path => setFolder({ path })} />
  </>
}
