import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { Option } from "effect"
import type { AssistantModel, WorkflowConversation, WorkflowMessage, WorkflowView } from "@magnitudedev/sdk"
import { AssistantButton, AssistantWindowView } from "./assistant-window"
import { assistantRefusalNotice, runFailureNotice } from "./messages"

const qwen: AssistantModel = { id: "qwen", name: "Qwen", usesTools: true }
const answer = (text: string, changes: string[] = [], end: Extract<WorkflowMessage, { _tag: "Assistant" }>["end"] = { _tag: "Done" }): WorkflowMessage => ({ _tag: "Assistant", text, changes, end })
const nothing = () => {}
const view = (options: { messages?: WorkflowMessage[]; answering?: WorkflowConversation["answering"]; lastChange?: WorkflowView["lastChange"]; current?: AssistantModel | null; installed?: AssistantModel[] } = {}) => renderToStaticMarkup(
  <AssistantWindowView workflowName="Text to image" conversation={{ messages: options.messages ?? [], answering: options.answering ?? Option.none() }} lastChange={options.lastChange ?? Option.none()}
    models={{ current: Option.fromNullable(options.current === undefined ? qwen : options.current), installed: options.installed ?? [qwen] }}
    notice={undefined} thinking="Thinking…" draft="hello" onDraft={nothing} onSend={nothing} onStop={nothing} onUndo={nothing} onModel={nothing} onModels={nothing} onClose={nothing} />)
const byAssistant = (summary: string): WorkflowView["lastChange"] => Option.some({ author: "Assistant", summary })
const count = (html: string, text: string) => html.split(text).length - 1

describe("the assistant window", () => {
  it("doesn’t block the page, and only the conversation in it scrolls", () => {
    const html = view({ messages: [{ _tag: "User", text: "hi" }] })
    expect(html).toContain('role="dialog"')
    expect(html).toContain('aria-modal="false"')
    expect(html).not.toMatch(/class="[^"]*\bfixed inset-0/)
    expect(html.match(/overflow-y-auto/g)).toHaveLength(1)
    expect(html).toMatch(/<[^>]*role="log"[^>]*overflow-y-auto|<[^>]*overflow-y-auto[^>]*role="log"/)
  })
  it("lists each change and offers Undo once, on the latest answer that changed something", () => {
    const messages = [answer("One.", ["Changed size"]), answer("Two.", ["Added upscale"]), answer("Three.")]
    const html = view({ messages, lastChange: byAssistant("Added upscale") })
    expect(html).toContain("Changed size")
    expect(count(html, "Undo")).toBe(1)
    expect(html.indexOf("Undo")).toBeGreaterThan(html.indexOf("Two."))
    expect(html.indexOf("Undo")).toBeLessThan(html.indexOf("Three."))
  })
  it("offers no Undo for the user’s own later change, or while answering", () => {
    const messages = [answer("One.", ["Changed size"])]
    expect(view({ messages, lastChange: Option.some({ author: "User", summary: "Changed prompt" }) })).not.toContain("Undo")
    expect(view({ messages, lastChange: byAssistant("Changed size"), answering: Option.some({ text: "", changes: [] }) })).not.toContain("Undo")
  })
  it("shows an answer as it’s written, and Stop", () => {
    expect(view({ answering: Option.some({ text: "", changes: [] }) })).toContain("Thinking…")
    const html = view({ answering: Option.some({ text: "Making it", changes: ["Changed size"] }) })
    expect(html).toContain("Making it")
    expect(html).toContain("Changed size")
    expect(html).toContain('aria-label="Stop"')
    expect(html).not.toContain('aria-label="Send"')
  })
  it("says how an answer ended early", () => {
    expect(view({ messages: [answer("Half", [], { _tag: "Stopped" })] })).toContain("Stopped")
    expect(view({ messages: [answer("", [], { _tag: "Failed", message: "The chat model was stopped." })] })).toContain("The chat model was stopped.")
  })
  it("leads to Models without a chat model, and asks for another when this one can’t use tools", () => {
    const none = view({ current: null, installed: [] })
    expect(none).toContain('Get a chat model')
    expect(none).toMatch(/aria-label="Send"[^>]*disabled=""|disabled=""[^>]*aria-label="Send"/)
    const plain = view({ current: { id: "p", name: "Plain", usesTools: false } })
    expect(plain).toContain("Plain can’t change workflows")
    expect(plain).toMatch(/aria-label="Send"[^>]*disabled=""|disabled=""[^>]*aria-label="Send"/)
    expect(view({ current: null })).toContain("Choose a chat model")
  })
})

describe("the assistant button", () => {
  it("keeps its name when it shrinks to an icon", () => {
    const html = renderToStaticMarkup(<AssistantButton onOpen={nothing} />)
    expect(html).toContain('aria-label="AI assistant"')
    expect(html).toContain("rounded-full")
  })
})

describe("asking for a fix", () => {
  it("is offered when the workflow is at fault, not when memory or ComfyUI is", () => {
    expect(runFailureNotice({ _tag: "Rejected", reasons: ["Bad node."] }).fixable).toBe(true)
    expect(runFailureNotice({ _tag: "Failed", message: "Shapes differ." }).fixable).toBe(true)
    expect(runFailureNotice({ _tag: "OutOfMemory" }).fixable).toBe(false)
    expect(runFailureNotice({ _tag: "StoppedResponding" }).fixable).toBe(false)
  })
  it("explains why a message wasn’t sent", () => {
    expect(assistantRefusalNotice("NoModel").title).toContain("chat model")
    expect(assistantRefusalNotice("AlreadyAnswering").title).toContain("still answering")
  })
  it("says when an answer changed nothing, whatever the answer claims", () => {
    expect(view({ messages: [answer("I changed the decoder.")] })).toContain("Nothing was changed")
    expect(view({ messages: [answer("I changed the size.", ["Changed size"])] })).not.toContain("Nothing was changed")
  })
})
