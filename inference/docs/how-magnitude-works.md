# How Magnitude works

Magnitude runs large open models on one personal machine by spreading them across GPU memory, RAM
and SSD. It combines a desktop app and CLI with its own Rust inference engine.

Its speed techniques target one bottleneck. When a single user generates text, the hardware mostly
waits for weights to be read, not for arithmetic. Expert streaming keeps the right weights close,
speculative decoding gets more tokens from each read, and flexible memory gives both as much room
as the machine can spare.

## System layers

The product layers manage models and sessions; the engine decides what to compute, and Seismic
decides how to compute it on each device.

```text
  ┌────────────────────────────────────────────────────────────┐
  │ Clients                                                    │
  │ Desktop app, CLI, external agents                          │
  └─────────────────────────────┬──────────────────────────────┘
                                ▼
  ┌────────────────────────────────────────────────────────────┐
  │ ACN, the background daemon (TypeScript)                    │
  │ Sessions, projects, settings, API gateway                  │
  └─────────────────────────────┬──────────────────────────────┘
                                ▼
  ┌────────────────────────────────────────────────────────────┐
  │ Inference service, reached through the ICN package (Rust)  │
  │ Downloads, hardware assessment, worker processes           │
  └─────────────────────────────┬──────────────────────────────┘
                                ▼
  ┌────────────────────────────────────────────────────────────┐
  │ Engine (Rust)                                              │
  │ Model families, scheduling, generation, conversation state │
  └─────────────────────────────┬──────────────────────────────┘
                                ▼
  ┌────────────────────────────────────────────────────────────┐
  │ Seismic (Rust)                                             │
  │ Kernel language, compiler, runtime                         │
  └─────────────────────────────┬──────────────────────────────┘
                                ▼
  ┌────────────────────────────────────────────────────────────┐
  │ Hardware backends                                          │
  │ Metal, CUDA, Vulkan, CPU                                   │
  └────────────────────────────────────────────────────────────┘
```

The engine can also be used as a library, without the HTTP service.

## From download to response

Most of the preparation happens once, at download or first load; after that, each request goes
straight to serving.

1. **Pick and download.** Magnitude profiles the hardware, recommends models and downloads GGUF
   files from Hugging Face. The model must belong to a supported family.
2. **Plan memory.** The engine divides memory between weights, conversation state (the KV cache)
   and other caches.
3. **Tune kernels.** On first load, it times kernel configurations on the actual device within a
   time limit. It keeps the fastest ones that meet its precision rules and reuses the results.
4. **Read the prompt (prefill).** The engine applies the chat template, tokenizes the input and
   processes it in chunks. Cached prefixes are shared between requests.
5. **Generate (decode).** The scheduler batches concurrent requests. When prompts and generation
   compete, decode runs first and prefill is owed a share of the time.

## Prefill and decode

Every request runs the model in two phases:

```text
  prompt: "I saw"             output: "the"  "cat"  ...
  ├──────── PREFILL ─────────┤├───────── DECODE ─────────►
    many known tokens per       one certain token per pass,
    pass, in chunks             plus any guessed rows
```

| | Prefill | Decode |
| --- | --- | --- |
| Input | Prompt tokens, all known in advance | The token just generated |
| Produces | Conversation state (KV cache), then the first output token | One or more output tokens per pass |
| Skipped when | A cached prefix already covers that part of the prompt | Never, while generating |
| Expert reads | Consecutive chunks go through the model layer by layer, so an expert they share is read once for the group | Predicted ahead with hints and front rows |

**The KV cache, by example.** At each attention layer, every token produces a key (what it can be
matched on) and a value (the information it contributes). Later tokens need both, so the engine
stores them instead of recomputing them. Continuing the example above, without guessed rows:

| Step | Tokens run through the model | KV cache afterward | Output |
| --- | --- | --- | --- |
| Prefill | "I", "saw" | "I saw" | "the" |
| Decode 1 | "the" | "I saw the" | "cat" |
| Decode 2 | "cat" | "I saw the cat" | next token |

Decode 1 runs only "the", and reads the keys and values of "I" and "saw" from the cache.

The cache can also outlive the request. If a 5,000-token conversation is still cached, a 50-token
follow-up prefills only about 50 tokens. If it was evicted, all 5,050 are prefilled: slower, but
nothing is lost. [Flexible memory](#flexible-memory) covers when it is evicted.

**Prefill is not prefetch.** Prefill is computation: it runs the prompt through the model. Prefetch is
data movement: it loads experts before they are needed. The next section covers prefetch.

## Expert streaming

  A mixture-of-experts (MoE) model activates only about 5% of its experts per token, so only those
  need to be in fast memory at that moment. On a machine with a separate GPU:

```text
  ┌───────────────────────────────────────────┐
  │ SSD: every expert, in the read-only file  │
  └─────────────────────┬─────────────────────┘
                        │ read or prefetch
                        ▼
  ┌───────────────────────────────────────────┐      ┌──────────────────────────┐
  │ RAM: next most useful experts             ├─────►│ CPU: can compute some    │
  └─────────────────────┬─────────────────────┘      │ misses                   │
                        │ promote                    └──────────────────────────┘
                        ▼
  ┌───────────────────────────────────────────┐      ┌──────────────────────────┐
  │ VRAM: shared layers, and a bank of the    ├─────►│ GPU: computes everything │
  │ most useful experts                       │      │ else                     │
  └───────────────────────────────────────────┘      └──────────────────────────┘
```

- **What stays in VRAM:** one ranking estimates how soon and how often each expert will be used,
  from measured routing history. It decides what is promoted and what is evicted.
- **What is prefetched:** lookahead hints name experts that later steps will probably need. So do
  "front rows", which run guessed future tokens early to see where they route.
  For example, while processing "the", the engine guesses that "cat" comes next and runs both in one
  pass. The real row, "the", waits for any expert it lacks. The front row, "cat", never waits: it
  skips missing experts and reports them to be read ahead. If "cat" proves right, its experts are
  already loaded or on their way. Front-row results are never emitted.
- **What is read first:** reads the current step is waiting on go ahead of prefetches. Prefetches
  run soonest-needed first, and unstarted ones are cancelled when their guess proves wrong.
- **What a miss costs:** the expert is used from RAM, or read from SSD if RAM lacks it. A wrong
  prediction costs time but never changes the output.

Prefetching overlaps a read with useful work, so the GPU waits less (timings are illustrative):

```text
WITHOUT PREFETCH: the GPU asks, then waits

  GPU  │ run "the" │░░░░░ waiting ░░░░░│ run "cat" │
  SSD  │           │ read cat's expert │           │
                   ▲
                   └ read starts only when "cat" needs it


WITH PREFETCH: the read overlaps useful work

  GPU  │ run "the"         │ run "cat" │
  SSD  │ read cat's expert │           │
       ▲                   ▲
       └ guess: "cat"      └ expert already loaded, no wait
         is next

  ───────────────────────────────────────────────► time
```

A **row** is one token position being run through the model. One GPU pass can process several rows,
of two kinds:

| | Real row | Front row |
| --- | --- | --- |
| Token | One the engine needs to process now ("the") | A guess at what comes later ("cat") |
| Purpose | Produce output | Find out which experts "cat" would use |
| Expert missing from fast memory | Waits for it | Skips it and reports it for prefetch |
| Result | Used to pick the next token | Never emitted |

- **Why run a front row:** each layer chooses its experts from the previous layer's output, so the
  way to see where a token routes is to run it. The front row does that early, in a pass that is
  happening anyway.
- **Why its result is never emitted:** it may have skipped missing experts, so its calculation can be
  incomplete. That is good enough to predict which experts to load, but not to produce text.
- **What happens next:** if "cat" proves right, it runs again as a real row in a later pass. If not,
  only some work is wasted.

In this example, E1, E2 and E7 stand for experts:

```text
              ONE GPU PASS
  ┌─────────────────────────────────────┐
  │ real row   "the"  needs E1, E2      │  E2 missing → WAIT for it
  │ front row  "cat"  needs E1, E7      │  E7 missing → SKIP, report it
  └──────────────────────────────┬──────┘
                                 │ "cat will probably need E7"
                                 ▼
                   ┌───────────────────────────┐
   SSD read queue  │ 1. E2  needed now         │  ← always goes first
                   │ 2. E7  prefetch           │  ← goes after
                   └─────────────┬─────────────┘
                                 ▼
                     Was "cat" the right guess?
                     │                        │
                    YES                       NO
                     ▼                        ▼
            E7 is loaded or           cancel E7 if its read
            on its way:               hasn't started; otherwise
            little or no wait         the read was wasted
```

On Apple Silicon, the GPU and CPU share one memory, so there is no separate RAM tier: experts move
from SSD into the bank.

### Where weights live

Placement means which memory holds each weight. vLLM normally keeps every weight in GPU memory.
Magnitude treats GPU memory as a cache for the most useful experts (the placement below is
illustrative):

```text
  vLLM, typical setup          MAGNITUDE, MoE model larger than VRAM

  ┌─ VRAM ────────────┐        ┌─ VRAM: fastest, smallest ─────────┐
  │ all weights       │        │ shared layers, always here        │
  │ E1 E2 E3 E4 E5    │        │ most useful experts: E1 E2 E7     │
  │ E6 E7 E8 E9 ...   │        └────▲─────────────────────────┬────┘
  └───────────────────┘             │ promote                 │ evict: copy back
                                    │                         ▼ if worth it
                               ┌────┴──────────────────────────────┐
                               │ RAM: next most useful: E3 E4 E9   │
                               └────▲──────────────────────────────┘
                                    │ read or prefetch
                               ┌────┴──────────────────────────────┐
                               │ SSD: every expert, read-only file │
                               │ E1 E2 E3 E4 E5 E6 E7 E8 E9 ...    │
                               └───────────────────────────────────┘
```

- **The SSD always has everything.** Moving an expert up never removes it from the model file, so
  nothing is ever written back to the SSD.
- **RAM and VRAM avoid duplicates.** Once an expert is promoted, RAM gives up its copy, so together
  the two hold as many different experts as possible.
- **Eviction may copy an expert back to RAM.** The engine does this when it expects the copy to cost
  less than reading the expert again. Otherwise it just frees the space.

## Speculative decoding
 
Checking several guessed tokens in one pass costs little more than generating one, because every
row reads the same weights.

| Step | Example |
| --- | --- |
| Drafter guesses | the · cat · sat · under |
| Main model wants | the · cat · sat · on |
| Result | Accept three, then emit "on": four tokens from one main-model pass |

- **Drafters:** a prediction head built into the model (MTP), or a separate drafter such as DFlash.
- **Adaptive length:** the engine measures how often guesses are right and what each launch costs.
  It then picks the draft length that commits the most tokens per second.
- **Limit:** one verification pass holds 16 rows, so at most 15 drafted tokens plus one certain
  token.
- **With expert streaming:** extra rows may need different experts, so checking them can add reads.
  The planner prices those reads when it chooses the length.

## Flexible memory

Magnitude fills spare memory with useful cache and gives it back when other programs need it. One
ledger per memory store records every byte the engine holds as one of two kinds:

- **Committed:** needed to keep serving, such as a request's state or the expert bank's minimum
  size.
- **Cache:** useful but disposable, such as extra experts, retained prompt prefixes or an idle
  drafter.

When memory runs short, each step happens only if the one before was not enough:

1. Release cache, lowest value per byte first.
2. Hold back new work while the expert bank is at its minimum.
3. Evict a request's state. Its accepted tokens are kept, so the state can be rebuilt by replaying
   them.
4. Unload the model, only if the shortage persists while there is active work.

The engine re-reads the operating system's memory figures between passes and when the system
reports memory pressure.

## Comparison with vLLM

vLLM is built mainly for high-throughput serving to many users; Magnitude is built to run large
models on one personal machine. vLLM details are as of 2026-12-19.

| | Magnitude | vLLM |
| --- | --- | --- |
| Typical use | One person and a few agents | Many concurrent users |
| MoE model larger than VRAM | Streams individual experts from RAM and SSD | Split across GPUs, or [static CPU offload](https://github.com/vllm-project/vllm/pull/34535); expert caching is [an open proposal](https://github.com/vllm-project/vllm/issues/38256) |
| GPU memory | Grows and shrinks with pressure from other programs | [Uses nearly all free memory](https://docs.vllm.ai/en/latest/configuration/optimization.html) on CUDA and ROCm unless capped |
| Kernels | Its own, tuned on the user's device | [Prebuilt optimized kernels plus torch.compile](https://docs.vllm.ai/en/latest/) |
| Models | GGUF files in supported families | [200+ Hugging Face architectures](https://docs.vllm.ai/en/latest/); GGUF is [highly experimental](https://docs.vllm.ai/en/latest/features/quantization/gguf.html) |
| Multiple GPUs | Sharding code exists in the engine | [Tensor, pipeline, data and expert parallelism](https://docs.vllm.ai/en/latest/) |

Several techniques are shared. vLLM also has continuous batching, prefix caching,
[speculative decoding with MTP and DFlash](https://vllm.ai/blog/2026-08-23-speculative-decoding-amd-gpus),
and [preemption with recompute](https://docs.vllm.ai/en/latest/configuration/optimization.html).

Choose Magnitude for a large MoE model on a desktop or Mac. Choose vLLM to serve many users from
GPUs that fit the model.

## Where to read in the code

| Topic | Start here |
| --- | --- |
| Engine overview | [engine/overview.md](engine/overview.md) |
| Scheduling and memory | [engine/scheduling.md](engine/scheduling.md) |
| Expert streaming | [experts/mod.rs](../engine/executor/src/experts/mod.rs), then [interest.rs](../engine/executor/src/experts/interest.rs) (prefetch) and [reuse.rs](../engine/executor/src/experts/reuse.rs) (ranking) |
| Speculative decoding | [drafting-and-verification.md](kernels/drafting-and-verification.md), [draft_control.rs](../engine/generation/src/draft_control.rs) |
| Kernel tuning | [tuning.md](tuning.md) |
| Seismic | [seismic/overview.md](seismic/overview.md) |
| API gateway | [inference-gateway.ts](../../packages/acn/src/inference-gateway.ts) |

This description comes from the repository's docs, module comments and layout at commit
`ca83dcb41`, not from a full code trace or benchmarks. The drafting doc still gives eight rows per
verification pass; the 16 used here is the value in
[verify_rows.seismic](../engine/kernels/kernels/verify_rows.seismic).
