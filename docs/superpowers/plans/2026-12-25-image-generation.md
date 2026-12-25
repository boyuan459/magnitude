# Image generation through ComfyUI: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development or superpowers:executing-plans, task by task. Steps use checkboxes.

**Goal:** Make images inside Magnitude with the user's own ComfyUI, with model downloads and an AI assistant that edits the workflow.

**Architecture:** A new package, `packages/image-generation`, owns everything about ComfyUI. The background service (`packages/acn`) runs it and exposes it as an `images` RPC namespace. The web app gets an Image page. No Rust changes.

**Tech stack:** TypeScript, Bun, Effect 3, `@effect/rpc`, React, effect-atom, Tailwind.

**Spec:** `docs/superpowers/specs/2026-12-25-image-generation-design.md`. Read it with this plan. The mockup is `image-page-in-place.html`.

## What to check in this review

- **Edit an image may not fit your GPU.** The smallest standard-ComfyUI version I found of Qwen-Image-Edit is about 20 GB, and your card has 16 GB. Task 12 tests this before building on it. If it fails, I'll bring you alternatives.
- **Large downloads on your computer:** about 12 GB in Task 9, and roughly 30 GB in Task 12. You have 230 GB free. I'll ask before each one.
- **You need to start ComfyUI** for the real checks in Tasks 9, 12, 15 and 16.
- **Commits:** approving this plan allows local commits on a new branch, `feat/image-generation`. Nothing is pushed.
- **You can stop after Task 9** and have a usable app: connect, download, generate.

## Global constraints

- Follow the root `AGENTS.md`, `packages/client-common/AGENTS.md` and `desktop/src/AGENTS.md`.
- Default address is `http://127.0.0.1:8188`. Get ComfyUI opens `https://www.comfy.org/download`.
- Offer only Apache 2.0, MIT, BSD and CC0 models. Download only `.safetensors` and `.gguf`.
- Model files use ComfyUI's normal folders and original names. If the name exists, use that file. Never rename a model.
- Never overwrite, change or delete a file the app didn't download.
- Never call `/interrupt` or clear ComfyUI's queue. Copy no ComfyUI code (GPL-3.0).
- Create image is 60% wide, Images 40%. Only the assistant conversation scrolls, at 800 × 600 and 1120 × 800.
- No `useEffect` for side effects and no native dialogs. Support light and dark themes, keyboard and screen readers.
- Every query publishes its change through `AcnChanges`. Every RPC declares `replaySafe` or `atMostOnce`.

## Review focus

- ComfyUI restarts during a run: the finished image is still found, or the run fails with a clear message. (Task 5)
- Another program creates the same file while ours downloads: theirs is kept. (Task 8)
- The prompt has quotes, line breaks, emoji or is very long: ComfyUI receives it unchanged. (Task 5)
- Two windows edit the same workflow: the later edit applies to the current version, and nothing is lost. (Task 4)
- The address has a trailing slash, no `http://`, or belongs to a program that isn't ComfyUI: it is corrected or clearly refused. (Task 2)

## File structure

`packages/image-generation/src/`
- `comfy-client.ts`: the only code that calls ComfyUI
- `connection.ts`: address, status, node descriptions, folders
- `check.ts`: the validity check, a pure function
- `edit.ts`: applies edits to a candidate, a pure function
- `workflow-store.ts`: the only code that writes workflows
- `catalog.ts`, `sizes.ts`: open models and size recommendation
- `model-files.ts`: find, download, delete
- `runs.ts`, `image-store.ts`: generating and saved images
- `import.ts`, `gpu-gate.ts`, `assistant/`
- `defaults/*.json`: default workflows
- `testing/fake-comfy.ts`: the fake ComfyUI server

Elsewhere
- `packages/acn-protocol/src/schemas/images.ts` and `boundary/images.ts`: shared types and RPCs
- `packages/acn/src/images.ts`: connects the package to the service
- `web/src/components/images/`: the page, one file per panel

---

## Stage 1: Connect and generate

### Task 1: Package, shared types and ComfyUI client

**Files:** create the package, `schemas/images.ts`, `comfy-client.ts`, `testing/fake-comfy.ts`, `comfy-client.test.ts`.

**Produces:**
- `ComfyClient`: `systemStats`, `objectInfo`, `modelFolders`, `models(kind)`, `submit(promptId, graph)`, `progress(promptId)`, `history(promptId)`, `view(file)`, `uploadImage(name, bytes)`, `cancel(promptId)`, `queue`, `free`
- `ComfyError`: `Unreachable | NotComfyUI | Rejected { nodeErrors } | TimedOut`
- `ApiGraph`: `Record<NodeId, { class_type, inputs }>`, where an input is a value or `[NodeId, outputIndex]`
- `startFakeComfy(options)`: a scoped local server that can reject, stall, drop its socket or stop

- [ ] Write tests: each call decodes the fake server's reply; HTML from another program gives `NotComfyUI`; a 400 gives `Rejected` with its node errors; `cancel` calls `/api/jobs/{id}/cancel`, and no test ever sees `/interrupt`.
- [ ] Run `bun test packages/image-generation`. Expect failures.
- [ ] Implement with Effect's `HttpClient` and Schema decoding. Model `api_node` and `output_node` in the node descriptions.
- [ ] Run again, then `bun run typecheck`. Expect both to pass. Commit.

### Task 2: Connection and the Image page shell

**Files:** create `connection.ts`, `boundary/images.ts`, `packages/acn/src/images.ts`, `web/src/components/images/{image-page,comfy-panel}.tsx`. Modify `boundary/acn.ts` in both packages, `acn/src/server.ts`, `client-common/src/application/{contracts,router}.ts`, `web/src/app.tsx`, `desktop/src/application-menu.ts`.

**Produces:**
- `ComfyConnection`: `state`, `connect(address)`, `resetAddress`, `setModelsFolder(path)`
- `ConnectionState`: `NotConnected { reason } | Connected { version, gpu, vramBytes, isLocal, hasGguf, folders }`
- RPCs `GetComfyConnection`, `ConnectComfy`, `ResetComfyAddress`, `SetComfyModelsFolder`
- `"image"` in `ApplicationPage` and `MainPage`

- [ ] Write tests: `127.0.0.1:8188/` becomes `http://127.0.0.1:8188`; a wrong program is refused with a message; the address and node descriptions survive a restart; a missing `/experiment/models` leaves the folder for the user to choose.
- [ ] Write a router test: `/image` opens the Image page. Write page tests for the panel's connected, failed and folded states.
- [ ] Run and expect failures. Implement, adding the RPCs wherever `ListModelLocations` is registered. Allow them for signed-in remote browsers, as `setModelStorage` is.
- [ ] Put Image between Chat and Models in the menu. Reuse `FolderPicker` for Change….
- [ ] Show the trusted-network warning when `isLocal` is false.
- [ ] Run `bun test` for the touched packages and typecheck. Commit.

### Task 3: The validity check

**Files:** create `check.ts`, `check.test.ts`.

**Produces:** `checkWorkflow(candidate: WorkflowDraft, nodes: NodeDescriptions, files: KnownFiles): Either<ValidWorkflow, NonEmptyArray<WorkflowProblem>>`
- `ValidWorkflow` is a branded type that only this function can create.
- `WorkflowProblem`: `UnknownNode | PaidNode | MissingInput | BadValue | BadConnection | Loop | NoImageOutput | BrokenSetting | UnknownFile`

- [ ] Write one failing test for each problem, plus one valid graph that passes. A file that isn't downloaded must pass.
- [ ] Run and expect failures. Implement, using a depth-first search for loops and reachability.
- [ ] Run and expect a pass. Commit.

### Task 4: Workflows edited in place

**Files:** create `edit.ts`, `workflow-store.ts`, `defaults/text-to-image.json`, and tests.

**Produces:**
- `WorkflowEdit`: `SetSetting | SetSize | SetModel | AddStep | RemoveStep | AddNode | RemoveNode | SetInput | Connect | AddSetting | RemoveSetting`
- `WorkflowStore`: `list`, `get(id)`, `edit(id, edits)`, `undo(id)`, `reset(id)`, `rename(id, name)`, `remove(id)`. Edits in one call succeed or fail together.
- Its only write method accepts `ValidWorkflow`, so an invalid workflow can't be saved.
- RPCs `ListWorkflows`, `GetWorkflow`, `EditWorkflow`, `UndoWorkflow`, `ResetWorkflow`

- [ ] Write tests: a refused edit leaves the saved file byte-for-byte the same; Undo repeats back to the start; Reset can be undone; an app update changes an unedited default but not an edited one.
- [ ] Write a test with 500 random edits from a fixed seed. After each one, the saved workflow must pass the check.
- [ ] Write a test where two edits run at the same time and both are kept.
- [ ] Run and expect failures. Implement with a per-workflow lock and an atomic file replace in the app's data folder.
- [ ] Merge repeated changes to the same setting into one Undo step, so typing a prompt doesn't create many.
- [ ] Make the default from ComfyUI's official Z-Image-Turbo template (MIT) and include its notice.
- [ ] Recheck saved workflows on each connection. Before the first connection, allow only `SetSetting`.
- [ ] Run and expect a pass. Commit.

### Task 5: Generating

**Files:** create `runs.ts`, `image-store.ts`, and tests.

**Produces:**
- `ImageRuns`: `start(workflowId)`, `cancel(runId)`, `current`
- `RunState`: `Waiting | Running { fraction } | Saving | Finished { imageIds } | Failed { reason } | Cancelled`
- `ImageStore`: `list(page)`, `read(imageId)`, `remove(imageId)`
- RPCs `StartImageRun`, `CancelImageRun`, `WatchImageRun`, `ListImages`, `GetImage`, `DeleteImage`

- [ ] Write tests: success saves the image with workflow version, settings and seed; a dropped socket still finishes through `/history`; a service restart recovers a finished run; a ComfyUI restart that lost the job gives `Failed`; a second start is refused while one is running.
- [ ] Write a test that quotes, line breaks, emoji and a 20,000-character prompt reach `/prompt` unchanged.
- [ ] Write a test that out-of-memory errors give the message about a smaller size or fewer images.
- [ ] Run and expect failures. Implement: save the run ID before submitting, and treat `/history` as the truth.
- [ ] Send images through `GetImage`, as chat attachments do, so existing access rules apply.
- [ ] Run and expect a pass. Commit.

### Task 6: Create image and Images panels

**Files:** create `create-panel.tsx`, `images-panel.tsx`, `workflow-menu.tsx`, `setting-fields.tsx`, and tests in `web/src/components/images/`.

- [ ] Write tests: Generate is off with a stated reason until connected, valid and ready; it becomes Cancel during a run; the arrows hide and show Create image; Edited and Reset to default appear only after a change; Reset asks first.
- [ ] Run and expect failures. Implement from the mockup with the existing `ui/` components.
- [ ] Add Save, Use these settings, Delete and click-to-enlarge.
- [ ] Add a browser check that measures overflow at both window sizes. Expect 0 pixels.
- [ ] Run tests and typecheck. Commit.

## Stage 2: Models

### Task 7: Open-model list and size recommendation

**Files:** create `catalog.ts`, `sizes.ts`, `scripts/check-catalog.ts`, and tests.

**Produces:**
- `CatalogModel`: name, tag, release month, maker, publisher, description, license, kind, `sizes`
- `ModelSize`: label, format, bytes, sha256, repository, revision, path, `vramBytes`, quality, loader node
- `recommendSizes(models, { vramBytes, hasGguf })` and `fitOf(size, vramBytes): "Fits" | "Tight" | "TooLarge"`

- [ ] Write tests: a 16 GB card gets Int8 for Z-Image-Turbo; an 8 GB card gets a smaller one; no GPU gets the smallest; Q sizes are never recommended; a license outside the four allowed kinds doesn't compile.
- [ ] Run and expect failures. Implement with these starting rules: needed memory is file size × 1.25 + 2 GB until measured; Fits is up to 90% of GPU memory, Tight up to 110%.
- [ ] Judge the workflow by its largest model, because ComfyUI can unload one before loading the next. Confirm this in Task 9.
- [ ] Add Z-Image-Turbo (Full, Int8, Nvfp4, Q8, Q4, Q2), the Qwen3 4B encoder (Full, Fp8, Fp4) and the image decoder. Pin revisions and check each license by hand, including the original model's.
- [ ] `check-catalog.ts` compares size, SHA-256, license and gating with Hugging Face. Run it and expect no differences. Commit.

### Task 8: Find, download and delete model files

**Files:** create `model-files.ts` and its test.

**Produces:**
- `ModelFiles`: `status(workflowId)`, `download(fileId, sizeId)`, `cancel(fileId)`, `remove(fileId, sizeId)`
- `FileStatus`: `Missing | Downloading { fraction } | Ready { source, differentVersion } | Failed { reason } | NotAvailable | NeedsAddOn`
- RPCs `WatchModelFiles`, `DownloadModelFile`, `CancelModelFile`, `DeleteModelFile`

- [ ] Write tests: a file with the same name in any of ComfyUI's folders is Ready with no download; a different size adds "different version than listed"; a stopped download resumes; a bad checksum deletes only the partial file; too little disk space is reported before starting.
- [ ] Write a test that hashes a folder of user files before and after download, reuse, delete and failure. Expect no change.
- [ ] Write a test where the same name appears during the download. Expect the other file to be kept.
- [ ] Write a test that ComfyUI's list never shows a partial file.
- [ ] Run and expect failures. Implement with `downloadArtifact`, using longer time limits (24 hours in total, 60 seconds without data).
- [ ] Download into a hidden folder beside the destination, then move with a hard link, which can't replace a file. If links aren't supported, check again and rename.
- [ ] Record each downloaded path, size and SHA-256. Delete only unchanged files on that record.
- [ ] Run and expect a pass. Commit.

### Task 9: Model rows and first real run

**Files:** create `model-list.tsx`, `size-dialog.tsx`, and tests. Modify `web/src/components/models/models-screen.tsx`.

- [ ] Write tests: the row shows name, tag, release month, license, maker and description, then the size option, then Download; every `FileStatus` has its own look; "View all" appears when rows don't fit; files not yet ready come first; a remote ComfyUI shows links instead of Download.
- [ ] Write tests: choosing a size changes the loader and keeps the earlier file; Delete warns about the user's own workflows.
- [ ] Run and expect failures. Implement. List image models on the Models page with size and Delete.
- [ ] Rerun the overflow check with five rows. Expect 0 pixels.
- [ ] **With your ComfyUI:** connect, download Z-Image-Turbo in the recommended sizes and generate. Then record memory use for each standard size and update `vramBytes`.
- [ ] Commit. **The app is usable from here.**

## Stage 3: History, import and more workflows

### Task 10: Earlier images

**Files:** create `history-dialog.tsx` and its test.

- [ ] Write tests: pages instead of scrolling; Use these settings restores the values through a normal edit; Delete removes the app's copy only.
- [ ] Run and expect failures, implement, run and expect a pass. Commit.

### Task 11: Import

**Files:** create `import.ts`, `import-dialog.tsx`, and tests. Add the RPC `ImportWorkflow`.

- [ ] Write tests: valid API-format JSON is saved; ComfyUI's ordinary format explains how to export the API format; paid or unknown nodes are refused by name; a file already in ComfyUI becomes "License unknown"; a missing one shows "Not available here"; a file name that tries to leave the models folder is refused.
- [ ] Run and expect failures. Implement: find prompt, size, count and seed settings in the graph, then save through `checkWorkflow`.
- [ ] Run and expect a pass. Commit.

### Task 12: Edit an image, and upscale

**Files:** create `defaults/edit-image.json`, `defaults/upscale.json`, `image-picker.tsx`, and tests.

- [ ] **First, with your ComfyUI:** run the official Qwen-Image-Edit template on the 16 GB card, using the smallest standard version. If it fails or is unusably slow, stop and bring you openly licensed alternatives.
- [ ] Write tests: input images go to `input/magnitude/`; a local one is removed once no run needs it; the picker accepts a file or an image on the page.
- [ ] Run and expect failures. Implement both workflows. Upscale starts from `Comfy-Org/Real-ESRGAN_repackaged` (BSD-3-Clause, 0.07 GB).
- [ ] Add the new files to the model list and run `check-catalog.ts`.
- [ ] Generate once with each workflow in real ComfyUI. Commit.

## Stage 4: GPU sharing and the assistant

### Task 13: Chat waits for images

**Files:** create `gpu-gate.ts`, `gpu-gate.test.ts`. Modify `acn/src/server.ts` (`makeInferenceProxy` and the Codex socket), `acn/src/chat/inference.ts` (`generate`), `acn/src/model-commands.ts` (loading a model), and the chat view.

**Produces:** `GpuGate`: `enterChat: Effect<() => void>`, `withImageRun(whenBusy: "Ask" | "Wait" | "Stop", run)`, `state`

It works as a first-come, first-served lock: many chat requests can share it, and an image run needs it alone. So held requests always go before the next image.

- [ ] Write tests: held requests continue in order after success, failure, cancel and a ComfyUI crash; a held request that is cancelled leaves the line; a new image waits for held requests; with no image running, responses are identical to before.
- [ ] Write tests: `/free` is called only when ComfyUI's queue is empty, before the next chat request or after two minutes, and a failed `/free` never blocks chat for more than 10 seconds.
- [ ] Run and expect failures. Implement. Hold only requests that need a model; model lists still answer at once. Skip the gate when ComfyUI is on another computer.
- [ ] Before a run, stop the loaded chat model with `stopActiveModel`. If it is answering, ask whether to wait or stop.
- [ ] Show "Waiting for your image to finish" with Cancel image in Chat.
- [ ] Run all existing `packages/acn` tests and expect a pass. Commit.

### Task 14: Assistant engine

**Files:** create `assistant/{toolkit,conversation,instructions}.ts` and tests.

**Produces:**
- Tools `change_settings`, `change_model`, `add_step`, `remove_step`, `edit_setting_list`, `look_up_node`, `edit_nodes`. Each change becomes one `WorkflowStore.edit` call.
- `ImageAssistant`: `send(workflowId, text)`, `stop(workflowId)`, `conversation(workflowId)`, `setModel(modelId)`
- RPCs `SendAssistantMessage`, `StopAssistant`, `WatchAssistant`, `SetAssistantModel`

- [ ] Write tests with a scripted model: a valid change is saved and listed; an invalid one returns the reasons, is tried at most three times, then reports that nothing changed; no tool can start a run or a download; a model outside the open list is refused.
- [ ] Write a test that text inside an imported workflow is given to the model as data and doesn't change which tools it has.
- [ ] Run and expect failures. Implement with `defineToolkit` and `createHarness` from `@magnitudedev/harness`, and the local provider in `packages/icn/src/provider`. Each turn enters `GpuGate`.
- [ ] Start on the model last used in Chat. With none, or one without tool support, say so and link to Models.
- [ ] Run and expect a pass. Commit.

### Task 15: Assistant window

**Files:** create `assistant-window.tsx` and its test.

- [ ] Write tests: the window doesn't block the page; closing keeps the conversation; only the latest change offers Undo; the button becomes a round icon at 800 × 600 and covers no controls; a run that ComfyUI rejects offers "Ask the assistant to fix it".
- [ ] Run and expect failures. Implement. Only the conversation scrolls.
- [ ] **With real ComfyUI and a local model:** "make it sharper", "make it wide", "add an upscale step", "let me control the upscale strength", then Undo. Record what passes and what doesn't. Commit.

## Finish

### Task 16: Whole-app check

- [ ] Run `bun run typecheck`, `bun run test` and the web build. Expect all to pass.
- [ ] Check the page in the desktop app and a browser, in light and dark themes, by keyboard only, at both sizes.
- [ ] Go through the spec's "When things go wrong" table and trigger each row once.
- [ ] Confirm that your own ComfyUI files, workflows and settings are unchanged.
- [ ] Add third-party notices, a README section on model licenses and generated content, and a changeset.
- [ ] Commit, then report what was tested and what wasn't. macOS, Windows and other GPUs won't have been.

## How to run it

- **Native (recommended):** I do every task in this session, then one fresh reviewer checks the whole branch. The tasks share many types, so keeping one context helps.
- **Subagent-driven:** a fresh agent does each task and another reviews it. More thorough, but it uses much more of your plan's usage.
