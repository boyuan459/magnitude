import { Effect } from "effect"

export interface FakeRequest { readonly method: string; readonly path: string; readonly body: unknown }

export interface FakeComfyOptions {
  readonly port?: number
  readonly stats?: unknown
  readonly nodes?: unknown
  readonly folders?: ReadonlyArray<{ readonly name: string; readonly folders: ReadonlyArray<string> }>
  /** Leaves out the experimental folder route, as another ComfyUI version may. */
  readonly withoutFolders?: boolean
  readonly models?: Readonly<Record<string, ReadonlyArray<string>>>
  /** The reply to `/prompt` when it refuses the graph. */
  readonly rejection?: unknown
  /** Answers every request with a web page, as another program would. */
  readonly html?: boolean
  /** How long a cancelled job still runs. */
  readonly cancelTakes?: number
  /** Images that can't be fetched at first. */
  readonly brokenViews?: number
  /** Never answers. */
  readonly stall?: boolean
}

export const fakeStats = {
  system: { os: "linux", comfyui_version: "0.49.3" },
  devices: [{ name: "cuda:0 NVIDIA GeForce RTX 4080 SUPER : cudaMallocAsync", type: "cuda", index: 0, vram_total: 16_700_000_000, vram_free: 15_000_000_000 }],
}

/** A small local ComfyUI: it answers the routes Magnitude uses and records every request. */
export const startFakeComfy = (options: FakeComfyOptions = {}) => Effect.acquireRelease(
  Effect.sync(() => {
    const requests: FakeRequest[] = []
    const history: Record<string, unknown> = {}
    const images = new Map<string, Uint8Array>()
    const running: string[] = []
    let brokenViews = options.brokenViews ?? 0
    const sockets = new Set<Bun.ServerWebSocket<undefined>>()
    const server = Bun.serve({
      port: options.port ?? 0,
      hostname: "127.0.0.1",
      websocket: {
        open: (socket) => { sockets.add(socket); socket.send(JSON.stringify({ type: "status", data: { status: {} } })) },
        close: (socket) => { sockets.delete(socket) },
        message: () => {},
      },
      fetch: async (request, self) => {
        const url = new URL(request.url)
        const path = url.pathname
        if (path === "/ws" && self.upgrade(request, { data: undefined })) return undefined
        const type = request.headers.get("content-type") ?? ""
        const body = request.method !== "POST" ? undefined
          : type.includes("json") ? await request.json()
          : type.includes("multipart") ? Object.fromEntries((await request.formData()).entries())
          : undefined
        requests.push({ method: request.method, path: `${path}${url.search}`, body })
        if (options.stall) return new Promise<Response>(() => {})
        if (options.html) return new Response("<html>Hello</html>", { headers: { "content-type": "text/html" } })
        if (path === "/system_stats") return Response.json(options.stats ?? fakeStats)
        if (path === "/object_info") return Response.json(options.nodes ?? {})
        if (path === "/experiment/models" && !options.withoutFolders) return Response.json(options.folders ?? [])
        if (path === "/queue") return Response.json({ queue_running: running.map(id => [0, id]), queue_pending: [] })
        if (path === "/free") return new Response(null, { status: 200 })
        if (path === "/prompt" && request.method === "POST") {
          if (options.rejection !== undefined) return Response.json(options.rejection, { status: 400 })
          const { prompt_id } = body as { prompt_id: string }
          running.push(prompt_id)
          return Response.json({ prompt_id, number: 0, node_errors: {} })
        }
        if (path === "/upload/image") {
          const { image, subfolder, type } = body as { image: File; subfolder: string; type: string }
          return Response.json({ name: image.name, subfolder, type })
        }
        if (path === "/view") {
          if (brokenViews-- > 0) return new Response(null, { status: 500 })
          const bytes = images.get(url.searchParams.get("filename") ?? "")
          return bytes ? new Response(new Uint8Array(bytes), { headers: { "content-type": "image/png" } }) : new Response(null, { status: 404 })
        }
        const one = path.split("/")
        if (one[1] === "object_info" && one[2]) {
          const nodes = (options.nodes ?? {}) as Record<string, unknown>
          return Response.json(one[2] in nodes ? { [one[2]]: nodes[one[2]] } : {})
        }
        if (one[1] === "models" && one[2]) {
          const files = options.models?.[one[2]]
          return files ? Response.json(files) : new Response(null, { status: 404 })
        }
        if (one[1] === "history" && one[2]) return Response.json(one[2] in history ? { [one[2]]: history[one[2]] } : {})
        if (path.startsWith("/api/jobs/") && path.endsWith("/cancel")) {
          const known = running.includes(one[3]!)
          const stop = () => { running.splice(0, running.length, ...running.filter(id => id !== one[3])) }
          if (options.cancelTakes === undefined) stop()
          else setTimeout(stop, options.cancelTakes)
          return Response.json({ cancelled: known })
        }
        return new Response(null, { status: 404 })
      },
    })
    const send = (type: string, data: unknown) => { for (const socket of sockets) socket.send(JSON.stringify({ type, data })) }
    return {
      address: `http://127.0.0.1:${server.port}`,
      requests,
      running,
      history,
      send,
      /** Ends a run with these images, as ComfyUI's history would show it. */
      finish: (promptId: string, files: Readonly<Record<string, Uint8Array>>, { type = "output", silently = false } = {}) => {
        for (const [name, bytes] of Object.entries(files)) images.set(name, bytes)
        history[promptId] = {
          outputs: { "9": { images: Object.keys(files).map(filename => ({ filename, subfolder: "", type })) } },
          status: { status_str: "success", completed: true, messages: [] },
        }
        running.splice(0, running.length, ...running.filter(id => id !== promptId))
        if (!silently) send("executing", { node: null, prompt_id: promptId })
      },
      fail: (promptId: string, exceptionType: string, message: string) => {
        history[promptId] = {
          outputs: {},
          status: { status_str: "error", completed: false, messages: [["execution_error", { exception_type: exceptionType, exception_message: message, node_type: "KSampler" }]] },
        }
        running.splice(0, running.length, ...running.filter(id => id !== promptId))
        send("executing", { node: null, prompt_id: promptId })
      },
      /** Loses a finished image. */
      lose: (name: string) => { images.delete(name) },
      dropSockets: () => { for (const socket of sockets) socket.terminate() },
      socketCount: () => sockets.size,
      stop: () => server.stop(true),
    }
  }),
  (fake) => Effect.promise(() => fake.stop()),
)
export type FakeComfy = Effect.Effect.Success<ReturnType<typeof startFakeComfy>>
