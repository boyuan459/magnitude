import { afterAll, beforeAll, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BunContext } from "@effect/platform-bun"
import { type WorkflowDraft, type WorkflowEdit, WorkflowId } from "@magnitudedev/acn-protocol"
import { Effect, Either, Option } from "effect"
import { checkWorkflow } from "./check"
import { describeEdits } from "./edit"
import type { NodeDescriptions } from "./comfy-client"
import { testFiles, testNodes, textToImage } from "./testing/text-to-image"
import { makeWorkflowStore } from "./workflow-store"

let root: string
beforeAll(() => { root = mkdtempSync(join(tmpdir(), "images-workflows-")) })
afterAll(() => rmSync(root, { recursive: true, force: true }))
let count = 0
const directory = () => { const path = join(root, String(count++)); mkdirSync(path); return path }

const ID = WorkflowId.make("text-to-image")
const store = (path = directory(), draft: WorkflowDraft = textToImage, nodes: NodeDescriptions = testNodes) => makeWorkflowStore({
  directory: path, defaults: Effect.succeed([{ id: ID, name: "Text to image", draft }]), nodes: Effect.succeed(nodes), files: testFiles, onChange: () => Effect.void,
})
type Store = Effect.Effect.Success<ReturnType<typeof store>>
const run = <A, E>(effect: Effect.Effect<A, E, BunContext.BunContext>) => Effect.runPromise(effect.pipe(Effect.provide(BunContext.layer)))
const prompt = (value: string): WorkflowEdit => ({ _tag: "SetSetting", setting: "prompt", value })
const value = (workflow: { draft: WorkflowDraft }, id: string) => workflow.draft.settings.find(setting => setting.id === id)?.value
const user = (edits: Store, ...all: [WorkflowEdit, ...WorkflowEdit[]]) => edits.edit(ID, all, { author: "User", summary: "Changed" })
const assistant = (edits: Store, ...all: [WorkflowEdit, ...WorkflowEdit[]]) => edits.edit(ID, all, { author: "Assistant", summary: "Changed" })

test("a default is listed and shown unedited, with no file of its own", () => run(Effect.gen(function* () {
  const path = directory()
  const workflows = yield* store(path)
  expect(yield* workflows.list).toEqual([{ id: ID, name: "Text to image", origin: "Default", edited: false }])
  expect(yield* workflows.get(ID)).toMatchObject({ edited: false, lastChange: Option.none(), problems: [] })
  expect(existsSync(join(path, `${ID}.json`))).toBe(false)
  expect(yield* Effect.flip(workflows.get(WorkflowId.make("nothing")))).toMatchObject({ _tag: "WorkflowNotFound" })
})))

test("an edit is kept after a restart", () => run(Effect.gen(function* () {
  const path = directory()
  yield* user(yield* store(path), prompt("a cat"))
  const again = yield* (yield* store(path)).get(ID)
  expect(value(again, "prompt")).toBe("a cat")
  expect(again).toMatchObject({ edited: true, lastChange: Option.some({ author: "User", summary: "Changed" }) })
})))

test("a refused edit says why and leaves the saved file as it was, even when others in the call are fine", () => run(Effect.gen(function* () {
  const path = directory()
  const workflows = yield* store(path)
  yield* user(workflows, prompt("a cat"))
  const before = readFileSync(join(path, `${ID}.json`), "utf8")
  const refused = yield* Effect.flip(assistant(workflows, prompt("a dog"), { _tag: "Connect", from: "29", output: 0, to: "3", input: "model" }))
  expect(refused).toMatchObject({ _tag: "WorkflowEditRefused" })
  expect(refused._tag === "WorkflowEditRefused" && refused.reasons.join()).toContain("model")
  expect(readFileSync(join(path, `${ID}.json`), "utf8")).toBe(before)
})))

test("each kind of edit does what it says", () => run(Effect.gen(function* () {
  const workflows = yield* store()
  yield* assistant(workflows, { _tag: "SetSetting", setting: "size", value: { width: 832, height: 1216 } })
  yield* assistant(workflows, { _tag: "SetSize", file: "model", size: "q4" })
  yield* assistant(workflows, { _tag: "SetInput", node: "3", input: "steps", value: 12 })
  yield* assistant(workflows, { _tag: "AddSetting", setting: { _tag: "Number", id: "steps", label: "Steps", inputs: [{ node: "3", input: "steps" }], min: 1, max: 50, step: 1, value: 12 } })
  let current = yield* workflows.get(ID)
  expect(value(current, "size")).toEqual({ width: 832, height: 1216 })
  expect(current.draft.files[0]).toMatchObject({ size: "q4" })
  expect(current.draft.graph["3"]?.inputs).not.toHaveProperty("steps")
  yield* assistant(workflows, { _tag: "RemoveSetting", setting: "steps" })
  yield* assistant(workflows, { _tag: "AddStep", step: "sharpen" })
  current = yield* workflows.get(ID)
  expect(current.draft.graph["3"]?.inputs.steps).toBe(12)
  const sharpen = Object.entries(current.draft.graph).find(([, node]) => node.class_type === "ImageSharpen")!
  expect(sharpen[1].inputs.image).toEqual(["8", 0])
  expect(current.draft.graph["9"]?.inputs.images).toEqual([sharpen[0], 0])
  yield* assistant(workflows, { _tag: "RemoveStep", step: "sharpen" })
  expect((yield* workflows.get(ID)).draft.graph["9"]?.inputs.images).toEqual(["8", 0])
})))

test("edits that would do nothing useful are refused", () => run(Effect.gen(function* () {
  const workflows = yield* store()
  const edits: WorkflowEdit[] = [
    { _tag: "SetSetting", setting: "nothing", value: 1 },
    { _tag: "SetSetting", setting: "count", value: "two" },
    { _tag: "SetSetting", setting: "count", value: 9 },
    { _tag: "SetInput", node: "3", input: "seed", value: 1 },
    { _tag: "SetInput", node: "28", input: "unet_name", value: "x.safetensors" },
    { _tag: "SetInput", node: "3", input: "stepz", value: 1 },
    { _tag: "SetSize", file: "model", size: "q99" },
    { _tag: "RemoveStep", step: "sharpen" },
    { _tag: "AddNode", node: "3", classType: "KSampler", inputs: {} },
    { _tag: "AddNode", node: "50", classType: "ConditioningZeroOut", inputs: { conditioning: ["27", 0], other: 1 } },
    { _tag: "RemoveNode", node: "9" },
    { _tag: "RemoveNode", node: "404" },
  ]
  for (const edit of edits) expect(yield* Effect.flip(assistant(workflows, edit)), JSON.stringify(edit)).toMatchObject({ _tag: "WorkflowEditRefused" })
  expect((yield* workflows.get(ID)).edited).toBe(false)
})))

test("Undo goes back one change at a time to the start, and typing counts as one change", () => run(Effect.gen(function* () {
  const workflows = yield* store()
  for (const text of ["a", "a c", "a cat"]) yield* user(workflows, prompt(text))
  yield* user(workflows, { _tag: "SetSetting", setting: "count", value: 4 })
  yield* user(workflows, prompt("a dog"))
  const prompts: unknown[] = []
  for (let step = 0; step < 3; step++) prompts.push(value(yield* workflows.undo(ID), "prompt"))
  expect(prompts).toEqual(["a cat", "a cat", ""])
  expect(yield* workflows.get(ID)).toMatchObject({ edited: false, lastChange: Option.none() })
  expect(yield* Effect.flip(workflows.undo(ID))).toMatchObject({ _tag: "WorkflowEditRefused" })
})))

test("Reset returns to the default and can itself be undone", () => run(Effect.gen(function* () {
  const workflows = yield* store()
  yield* user(workflows, prompt("a cat"))
  expect(yield* workflows.reset(ID)).toMatchObject({ edited: false })
  expect(value(yield* workflows.undo(ID), "prompt")).toBe("a cat")
})))

test("an app update changes a workflow nobody edited, and leaves an edited one alone until Reset", () => run(Effect.gen(function* () {
  const updated: WorkflowDraft = { ...textToImage, settings: textToImage.settings.map(setting => setting._tag === "Number" ? { ...setting, value: 2 } : setting) }
  const untouched = directory()
  yield* store(untouched)
  expect(value(yield* (yield* store(untouched, updated)).get(ID), "count")).toBe(2)
  const edited = directory()
  yield* user(yield* store(edited), prompt("a cat"))
  const later = yield* store(edited, updated)
  expect(value(yield* later.get(ID), "count")).toBe(1)
  expect(value(yield* later.reset(ID), "count")).toBe(2)
})))

test("two edits at the same time are both kept", () => run(Effect.gen(function* () {
  const workflows = yield* store()
  yield* Effect.all([user(workflows, prompt("a cat")), user(workflows, { _tag: "SetSetting", setting: "count", value: 3 }), assistant(workflows, { _tag: "SetInput", node: "3", input: "cfg", value: 2 })], { concurrency: "unbounded" })
  const { draft } = yield* workflows.get(ID)
  expect([value({ draft }, "prompt"), value({ draft }, "count"), draft.graph["3"]?.inputs.cfg]).toEqual(["a cat", 3, 2])
})))

test("a workflow this ComfyUI can't run any more says what is missing", () => run(Effect.gen(function* () {
  const { KSampler: _, ...without } = testNodes
  const { problems } = yield* (yield* store(directory(), textToImage, without)).get(ID)
  expect(problems.join()).toContain("KSampler")
})))

test("whatever edits are tried, the stored workflow always passes the check", () => run(Effect.gen(function* () {
  let state = 12345
  const random = (below: number) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return Math.floor(state / 2 ** 32 * below) }
  const pick = <T>(from: ReadonlyArray<T>): T => from[random(from.length)]!
  const nodes = ["3", "8", "9", "13", "27", "28", "29", "30", "33", "50", "51", "404"]
  const inputs = ["model", "steps", "cfg", "images", "image", "samples", "vae", "clip", "text", "seed", "unet_name", "width", "conditioning"]
  const values = [0, 1, 8, -1, 1.5, 1e9, "x", "", null, true, "euler", ["8", 0], ["50", 0], ["3", 0], { width: 512, height: 512 }, { width: 7 }]
  const classes = [...Object.keys(testNodes), "Nothing"]
  const makers: ReadonlyArray<() => WorkflowEdit> = [
    () => ({ _tag: "SetSetting", setting: pick(["prompt", "size", "count", "seed", "extra"]), value: pick(values) }),
    () => ({ _tag: "SetSize", file: pick(["model", "encoder", "zzz"]), size: pick(["int8", "q4", "fp8", "bad"]) }),
    () => ({ _tag: "SetModel", file: pick(["model", "encoder"]), model: pick(["z-image", "qwen", "ae"]), size: pick(["int8", "fp8", "full"]) }),
    () => ({ _tag: "AddStep", step: "sharpen" }),
    () => ({ _tag: "RemoveStep", step: "sharpen" }),
    () => ({ _tag: "AddNode", node: pick(nodes), classType: pick(classes), inputs: Object.fromEntries([[pick(inputs), pick(values)], [pick(inputs), pick(values)]]) }),
    () => ({ _tag: "AddNode", node: pick(nodes), classType: "ConditioningZeroOut", inputs: { conditioning: ["27", 0] } }),
    () => ({ _tag: "RemoveNode", node: pick(nodes) }),
    () => ({ _tag: "SetInput", node: pick(nodes), input: pick(inputs), value: pick(values) }),
    () => ({ _tag: "Connect", from: pick(nodes), output: random(2), to: pick(nodes), input: pick(inputs) }),
    () => ({ _tag: "AddSetting", setting: { _tag: "Number", id: pick(["extra", "count"]), label: "Extra", inputs: [{ node: pick(nodes), input: pick(["steps", "cfg", "denoise"]) }], min: 0, max: 50, step: 1, value: pick([1, 8, 99]) } }),
    () => ({ _tag: "RemoveSetting", setting: pick(["extra", "count", "seed", "prompt"]) }),
  ]
  const path = directory()
  const workflows = yield* store(path)
  let accepted = 0
  for (let step = 0; step < 500; step++) {
    const before = existsSync(join(path, `${ID}.json`)) ? readFileSync(join(path, `${ID}.json`), "utf8") : ""
    const action = random(20)
    const result = yield* Effect.either(action === 0 ? workflows.undo(ID) : action === 1 ? workflows.reset(ID) : assistant(workflows, pick(makers)()))
    if (Either.isRight(result)) accepted++
    else expect(existsSync(join(path, `${ID}.json`)) ? readFileSync(join(path, `${ID}.json`), "utf8") : "").toBe(before)
    const { draft } = yield* workflows.get(ID)
    expect(Either.isRight(checkWorkflow(draft, testNodes, testFiles))).toBe(true)
  }
  expect(accepted).toBeGreaterThan(50)
  expect(accepted).toBeLessThan(450)
})), 30_000)

test("a change is described by what the user sees", () => {
  expect(describeEdits(textToImage, [prompt("a cat")])).toBe("Changed prompt")
  expect(describeEdits(textToImage, [{ _tag: "AddStep", step: "sharpen" }])).toBe("Added sharpen")
  expect(describeEdits(textToImage, [prompt("a"), { _tag: "RemoveStep", step: "sharpen" }])).toBe("Changed the workflow")
})
