import type { ImageModel, ImageModelSize, ModelFit, WorkflowDraft } from "@magnitudedev/acn-protocol"
import { Option } from "effect"
import { catalog, type CatalogModel, fileNameOf, GGUF_LOADER, type ModelSize } from "./catalog"

const GiB = 1024 ** 3
/** Assumed until ComfyUI reports a graphics card. */
const COMMON_GPU_BYTES = 12 * GiB

/** Graphics memory a size needs to run without pauses. Only an estimate: ComfyUI fills what is free, and moves parts of a model out when they don't fit. */
const memoryOf = ({ bytes }: ModelSize): number => bytes * 1.25 + 2 * GiB

export const fitOf = (size: ModelSize, gpuBytes: number): ModelFit => {
  const share = memoryOf(size) / gpuBytes
  return share <= 0.9 ? "Fits" : share <= 1.1 ? "Tight" : "TooLarge"
}

/** The part of the graphics card a text encoder may fill; a better one adds little to an image. */
const HELPER_SHARE = 0.46

/**
 * The size to use for each model: the best that fits. ComfyUI can put one model aside before loading the next, so each
 * is chosen on its own, and workflows that share a model share its file. `gpuBytes` is 0 without a graphics card.
 */
export const recommendSizes = (models: ReadonlyArray<CatalogModel>, gpuBytes: Option.Option<number>): ReadonlyMap<string, string> => {
  const gpu = Option.getOrElse(gpuBytes, () => COMMON_GPU_BYTES)
  const best = ({ kind, sizes }: CatalogModel): ModelSize => {
    const ready = sizes.filter(({ loader }) => loader !== GGUF_LOADER).sort((a, b) => b.bytes - a.bytes)
    return ready.find(size => kind === "diffusion_models" ? fitOf(size, gpu) === "Fits" : size.bytes <= gpu * HELPER_SHARE) ?? ready.at(-1) ?? sizes[0]
  }
  return new Map(models.map(model => [model.id, best(model).id]))
}

/** The recommended size for each listed model in a workflow. */
export const recommendedFor = (draft: WorkflowDraft, gpuBytes: Option.Option<number>, models: ReadonlyArray<CatalogModel> = catalog): ReadonlyMap<string, string> =>
  recommendSizes(models.filter(({ id }) => draft.files.some(file => file._tag === "Listed" && file.model === id)), gpuBytes)

export const withRecommendedSizes = (draft: WorkflowDraft, gpuBytes: Option.Option<number>): WorkflowDraft => {
  const sizes = recommendedFor(draft, gpuBytes)
  return { ...draft, files: draft.files.map(file => file._tag === "Listed" ? { ...file, size: sizes.get(file.model) ?? file.size } : file) }
}

/** The models as the page shows them, for this graphics card and ComfyUI. */
export const describeModels = (gpuBytes: Option.Option<number>, hasGguf: boolean, models: ReadonlyArray<CatalogModel> = catalog): ReadonlyArray<ImageModel> => {
  const describe = (size: ModelSize): ImageModelSize => ({
    id: size.id, label: size.label, quality: size.quality, bytes: size.bytes, filename: fileNameOf(size),
    page: `https://huggingface.co/${size.repository}/blob/${size.revision}/${size.path}`,
    fit: Option.map(Option.filter(gpuBytes, gpu => gpu > 0), gpu => fitOf(size, gpu)),
    needsAddOn: size.loader === GGUF_LOADER && !hasGguf,
  })
  return models.map(({ id, name, tag, released, license, maker, publisher, description, sizes: [first, ...rest] }) =>
    ({ id, name, tag, released: Option.fromNullable(released), license, maker, publisher, description, sizes: [describe(first), ...rest.map(describe)] }))
}
