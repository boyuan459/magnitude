import type { WorkflowDraft } from "@magnitudedev/acn-protocol"
import { Option, Schema } from "effect"
import { NodeDescriptions } from "../comfy-client"
import type { KnownFiles } from "../check"

/** The nodes the test workflow uses, as ComfyUI 0.49.3 describes them, and a few more to edit with. */
export const testNodes = Schema.decodeUnknownSync(NodeDescriptions)({
  UNETLoader: { input: { required: { unet_name: [[]], weight_dtype: [["default", "fp8_e4m3fn"]] } }, output: ["MODEL"] },
  UnetLoaderGGUF: { input: { required: { unet_name: [[]] } }, output: ["MODEL"] },
  CLIPLoader: { input: { required: { clip_name: [[]], type: [["sd3", "lumina2"]] }, optional: { device: [["default", "cpu"]] } }, output: ["CLIP"] },
  VAELoader: { input: { required: { vae_name: [["ae.safetensors"]] } }, output: ["VAE"] },
  CLIPTextEncode: { input: { required: { text: ["STRING", { multiline: true }], clip: ["CLIP"] } }, output: ["CONDITIONING"] },
  ConditioningZeroOut: { input: { required: { conditioning: ["CONDITIONING"] } }, output: ["CONDITIONING"] },
  EmptySD3LatentImage: { input: { required: {
    width: ["INT", { min: 16, max: 16384, step: 16 }], height: ["INT", { min: 16, max: 16384, step: 16 }], batch_size: ["INT", { min: 1, max: 4096 }],
  } }, output: ["LATENT"] },
  KSampler: { input: { required: {
    model: ["MODEL"], seed: ["INT", { min: 0, max: 18446744073709551615 }], steps: ["INT", { min: 1, max: 10000 }],
    cfg: ["FLOAT", { min: 0, max: 100 }], sampler_name: [["euler", "res_multistep"]], scheduler: ["COMBO", { options: ["simple", "normal"] }],
    positive: ["CONDITIONING"], negative: ["CONDITIONING"], latent_image: ["LATENT"], denoise: ["FLOAT", { min: 0, max: 1 }],
  } }, output: ["LATENT"] },
  VAEDecode: { input: { required: { samples: ["LATENT"], vae: ["VAE"] } }, output: ["IMAGE"] },
  ImageSharpen: { input: { required: {
    image: ["COMFY_MATCHTYPE_V3", { template: { allowed_types: "IMAGE,MASK" } }],
    sharpen_radius: ["INT", { min: 1, max: 31 }], sigma: ["FLOAT", { min: 0.1, max: 10 }], alpha: ["FLOAT", { min: 0, max: 5 }],
  } }, output: ["COMFY_MATCHTYPE_V3"] },
  BatchImagesNode: { input: { required: { images: ["COMFY_AUTOGROW_V3", { template: { input: { required: { image: ["IMAGE", {}] } }, prefix: "image", min: 1, max: 50 } }] } }, output: ["IMAGE"] },
  ResizeImageMaskNode: { input: { required: {
    input: ["COMFY_MATCHTYPE_V3", {}],
    resize_type: ["COMFY_DYNAMICCOMBO_V3", { options: [{ key: "scale by multiplier", inputs: { required: { multiplier: ["FLOAT", { min: 0.01, max: 8 }] } } }, { key: "none", inputs: { required: {} } }] }],
  } }, output: ["COMFY_MATCHTYPE_V3"] },
  LoadImage: { input: { required: { image: [[], { image_upload: true }] } }, output: ["IMAGE", "MASK"] },
  SaveImage: { input: { required: { images: ["IMAGE"], filename_prefix: ["STRING", { default: "ComfyUI" }] } }, output: ["IMAGE"], output_node: true },
  PaidImage: { input: { required: {} }, output: ["IMAGE"], api_node: true },
})

export const testFiles: KnownFiles = (model, size) => Option.fromNullable(({
  "z-image/int8": { filename: "z_int8.safetensors", loader: "UNETLoader" },
  "z-image/q4": { filename: "z_q4.gguf", loader: "UnetLoaderGGUF" },
  "qwen/fp8": { filename: "qwen_fp8.safetensors", loader: "CLIPLoader" },
  "ae/full": { filename: "ae.safetensors", loader: "VAELoader" },
} as Record<string, { filename: string; loader: string }>)[`${model}/${size}`])

export const textToImage: WorkflowDraft = {
  graph: {
    "3": { class_type: "KSampler", inputs: { model: ["28", 0], positive: ["27", 0], negative: ["33", 0], latent_image: ["13", 0], steps: 8, cfg: 1, sampler_name: "res_multistep", scheduler: "simple", denoise: 1 } },
    "8": { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["29", 0] } },
    "9": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: "Magnitude" } },
    "13": { class_type: "EmptySD3LatentImage", inputs: {} },
    "27": { class_type: "CLIPTextEncode", inputs: { clip: ["30", 0] } },
    "28": { class_type: "UNETLoader", inputs: { weight_dtype: "default" } },
    "29": { class_type: "VAELoader", inputs: {} },
    "30": { class_type: "CLIPLoader", inputs: { type: "lumina2" } },
    "33": { class_type: "ConditioningZeroOut", inputs: { conditioning: ["27", 0] } },
  },
  settings: [
    { _tag: "Text", id: "prompt", label: "Prompt", inputs: [{ node: "27", input: "text" }], value: "" },
    { _tag: "Size", id: "size", label: "Size", width: [{ node: "13", input: "width" }], height: [{ node: "13", input: "height" }], value: { width: 1024, height: 1024 } },
    { _tag: "Number", id: "count", label: "Images", inputs: [{ node: "13", input: "batch_size" }], min: 1, max: 8, step: 1, value: 1 },
    { _tag: "Seed", id: "seed", label: "Seed", inputs: [{ node: "3", input: "seed" }], value: null },
  ],
  files: [
    { _tag: "Listed", id: "model", at: { node: "28", input: "unet_name" }, model: "z-image", size: "int8" },
    { _tag: "Listed", id: "encoder", at: { node: "30", input: "clip_name" }, model: "qwen", size: "fp8" },
    { _tag: "Listed", id: "decoder", at: { node: "29", input: "vae_name" }, model: "ae", size: "full" },
  ],
  output: "9",
}
