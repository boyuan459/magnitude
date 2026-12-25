import type { ReactNode } from "react"
import { Cause, Option } from "effect"
import { Atom, Result, useAtom, useAtomSet, useAtomValue } from "@effect-atom/atom-react"
import { ArrowUpIcon, CheckIcon, SparkleIcon, StopIcon, XIcon } from "@phosphor-icons/react"
import { useAgentClient } from "@magnitudedev/client-common"
import type { AssistantModels, WorkflowConversation, WorkflowId, WorkflowMessage, WorkflowView } from "@magnitudedev/sdk"
import { useNavigate } from "../../session"
import { ErrorNotice, type NoticeContent } from "../error-notice"
import { Button } from "../ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select"
import { assistantRefusalNotice } from "./messages"
import { WaitingForImage } from "./waiting-for-image"

/** Kept while the app is open, so closing the window or visiting another page loses nothing. */
const windowOpen = Atom.keepAlive(Atom.make(false))
const unsent = Atom.keepAlive(Atom.make(""))

/** What the row under the button leaves free for it. */
export const ASSISTANT_BUTTON_SPACE = "pr-10 [@media(min-width:1000px)]:pr-32"

/** Floats over the page: a round icon in small windows, with its name in larger ones. */
export const AssistantButton = ({ onOpen }: { onOpen: () => void }) =>
  <Button aria-label="AI assistant" onClick={onOpen} className="absolute right-3 bottom-3 z-10 size-9 rounded-full p-0 shadow-md [@media(min-width:1000px)]:w-auto [@media(min-width:1000px)]:px-3.5">
    <SparkleIcon weight="fill" aria-hidden="true" /><span className="hidden [@media(min-width:1000px)]:inline">AI assistant</span>
  </Button>

const Changes = ({ changes, children }: { changes: ReadonlyArray<string>; children?: ReactNode }) => changes.length === 0 ? null : <ul className="mt-1.5 flex flex-col gap-0.5 text-xs text-slate-600 dark:text-slate-400">
  {changes.map((change, index) => <li key={index} className="flex items-start gap-1.5"><CheckIcon aria-hidden="true" className="mt-0.5 size-3 shrink-0" /><span className="min-w-0 break-words">{change}</span></li>)}
  {children}
</ul>
const Said = ({ text }: { text: string }) => text === "" ? null : <p className="m-0 whitespace-pre-wrap break-words">{text}</p>

function Message({ message, undo }: { message: WorkflowMessage; undo: ReactNode }) {
  if (message._tag === "User") return <div className="max-w-[85%] self-end rounded-lg bg-slate-150 px-2.5 py-1.5 whitespace-pre-wrap break-words dark:bg-slate-750">{message.text}</div>
  return <div>
    <Said text={message.text} />
    <Changes changes={message.changes}>{undo && <li className="pl-4.5">{undo}</li>}</Changes>
    {message.end._tag === "Done" && message.changes.length === 0 && <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Nothing was changed</p>}
    {message.end._tag !== "Done" && <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{message.end._tag === "Stopped" ? "Stopped" : message.end.message}</p>}
  </div>
}

export function AssistantWindowView({ workflowName, conversation: { messages, answering }, lastChange, models: { current, installed }, notice, thinking, draft, onDraft, onSend, onStop, onUndo, onModel, onModels, onClose }: {
  workflowName: string
  conversation: WorkflowConversation
  lastChange: WorkflowView["lastChange"]
  models: AssistantModels
  notice: NoticeContent | undefined
  /** Shown until the answer begins. */
  thinking: ReactNode
  draft: string
  onDraft: (text: string) => void
  onSend: () => void
  onStop: () => void
  onUndo: () => void
  onModel: (id: string) => void
  onModels: () => void
  onClose: () => void
}) {
  const usable = Option.exists(current, ({ usesTools }) => usesTools)
  const canSend = usable && Option.isNone(answering) && draft.trim() !== ""
  const changed = messages.findLastIndex(message => message._tag === "Assistant" && message.changes.length > 0)
  const undoable = Option.isNone(answering) ? Option.filter(lastChange, ({ author }) => author === "Assistant") : Option.none()
  return <div role="dialog" aria-modal="false" aria-label="AI assistant" onKeyDown={event => { if (event.key === "Escape") onClose() }}
    className="absolute right-3 bottom-3 z-20 flex h-[calc(100%-1.5rem)] max-h-[34rem] w-[min(22rem,calc(100%-1.5rem))] flex-col gap-2 rounded-xl border border-slate-200 bg-white p-3 text-[13px] leading-5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
    <div className="flex shrink-0 items-center justify-between gap-2">
      <div className="min-w-0"><h2 className="text-sm font-semibold">AI assistant</h2><p className="truncate text-xs text-slate-500 dark:text-slate-400">Changes “{workflowName}”</p></div>
      <Button variant="ghost" size="icon-sm" aria-label="Close AI assistant" onClick={onClose}><XIcon /></Button>
    </div>
    {/* Reversed, so it stays at the newest message. */}
    <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto" role="log" aria-label="Conversation" tabIndex={0}>
      <div className="mb-auto flex flex-col gap-3">
        {messages.length === 0 && Option.isNone(answering) && <p className="text-slate-500 dark:text-slate-400">Say what to change, such as “make it wide” or “make it sharper”. You can undo every change.</p>}
        {messages.map((message, index) => <Message key={index} message={message} undo={index === changed && Option.isSome(undoable)
          && <Button variant="link" size="unstyled" className="text-xs" title={undoable.value.summary} onClick={onUndo}>Undo</Button>} />)}
        {Option.isSome(answering) && <div>
          {answering.value.text === "" && answering.value.changes.length === 0 ? <div className="text-slate-500 dark:text-slate-400">{thinking}</div> : <Said text={answering.value.text} />}
          <Changes changes={answering.value.changes} />
        </div>}
      </div>
    </div>
    {notice && <ErrorNotice {...notice} className="shrink-0" />}
    {installed.length === 0
      ? <p className="shrink-0 text-xs text-slate-600 dark:text-slate-400">The assistant runs on a chat model on this computer. <Button variant="link" size="unstyled" className="text-xs" onClick={onModels}>Get a chat model</Button></p>
      : Option.isSome(current) && !usable && <p className="shrink-0 text-xs text-slate-600 dark:text-slate-400">{current.value.name} can’t change workflows. Choose another model, or <Button variant="link" size="unstyled" className="text-xs" onClick={onModels}>get one</Button>.</p>}
    <form className="flex shrink-0 flex-col gap-2" onSubmit={event => { event.preventDefault(); if (canSend) onSend() }}>
      <textarea aria-label="Message" placeholder="What should change?" autoFocus rows={2} maxLength={20_000} value={draft} onChange={event => onDraft(event.target.value)}
        onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (canSend) onSend() } }}
        className="resize-none rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900 outline-none placeholder:text-slate-500 focus-visible:border-blue-500 focus-visible:ring-2 focus-visible:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100" />
      <div className="flex items-center justify-between gap-2">
        {installed.length > 0 ? <Select value={Option.getOrNull(Option.map(current, ({ id }) => id))} onValueChange={id => { if (id !== null) onModel(id) }}>
          <SelectTrigger aria-label="Chat model" className="min-w-0 flex-1 text-xs"><SelectValue>{Option.match(current, { onNone: () => "Choose a chat model", onSome: ({ name }) => name })}</SelectValue></SelectTrigger>
          <SelectContent>{installed.map(({ id, name, usesTools }) => <SelectItem key={id} value={id} disabled={!usesTools}>{name}{usesTools ? "" : " (can’t change workflows)"}</SelectItem>)}</SelectContent>
        </Select> : <span />}
        {Option.isSome(answering)
          ? <Button key="stop" type="button" variant="outline" size="icon-sm" aria-label="Stop" onClick={onStop}><StopIcon weight="fill" /></Button>
          : <Button key="send" type="submit" size="icon-sm" aria-label="Send" disabled={!canSend}><ArrowUpIcon /></Button>}
      </div>
    </form>
  </div>
}

/** Opens the window and sends a message for the user. */
export const useAskAssistant = (id: WorkflowId) => {
  const client = useAgentClient()
  const setOpen = useAtomSet(windowOpen)
  const send = useAtomSet(client.Images.SendAssistantMessage)
  return (text: string) => { setOpen(true); send({ id, text }) }
}

function AssistantWindow({ id, name, onClose }: { id: WorkflowId; name: string; onClose: () => void }) {
  const client = useAgentClient()
  const navigate = useNavigate()
  const [draft, setDraft] = useAtom(unsent)
  const read = useAtomValue(client.Images.GetAssistantConversation({ id })).result
  const conversation = Option.getOrElse(Result.value(read), (): WorkflowConversation => ({ messages: [], answering: Option.none() }))
  const models = Result.value(useAtomValue(client.Images.GetAssistantModels({})).result)
  const workflow = Result.value(useAtomValue(client.Images.GetWorkflow({ id })).result)
  const send = useAtomSet(client.Images.SendAssistantMessage, { mode: "promise" })
  const sending = useAtomValue(client.Images.SendAssistantMessage)
  const stop = useAtomSet(client.Images.StopAssistant)
  const undo = useAtomSet(client.Images.UndoWorkflow)
  const setModel = useAtomSet(client.Images.SetAssistantModel)
  const refusal = Result.isFailure(sending) ? Option.getOrUndefined(Cause.failureOption(sending.cause)) : undefined
  const notice: NoticeContent | undefined = Result.isFailure(read) ? { title: "Couldn’t read this conversation", description: "Restart Magnitude, then try again." }
    : refusal === undefined ? undefined
    : refusal._tag === "AssistantRefused" ? assistantRefusalNotice(refusal.reason) : { title: "The message wasn’t sent", description: "Try again." }
  // Until the models are known, nothing is said about them.
  if (Option.isNone(models)) return null
  return <AssistantWindowView workflowName={name} conversation={conversation} models={models.value} notice={notice} draft={draft}
    lastChange={Option.flatMap(workflow, ({ lastChange }) => lastChange)} thinking={<WaitingForImage answering={false}>Thinking…</WaitingForImage>}
    onDraft={setDraft} onStop={() => stop({ id })} onUndo={() => undo({ id })} onModel={model => setModel({ model })} onModels={() => navigate("models")} onClose={onClose}
    // What was typed stays until it has arrived.
    onSend={() => { const text = draft; void send({ id, text }).then(() => setDraft(current => current === text ? "" : current), () => {}) }} />
}

export function Assistant({ id, name }: { id: WorkflowId; name: string }) {
  const [open, setOpen] = useAtom(windowOpen)
  return open ? <AssistantWindow id={id} name={name} onClose={() => setOpen(false)} /> : <AssistantButton onOpen={() => setOpen(true)} />
}
