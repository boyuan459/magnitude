import { Option } from "effect"
import type { KnownFiles, ModelPartners } from "./check"

/** The loader the ComfyUI-GGUF add-on provides. */
export const GGUF_LOADER = "UnetLoaderGGUF"

/** The licenses Magnitude offers models under. Free to download isn't enough. */
export type OpenLicense = "Apache 2.0" | "MIT" | "BSD 2-Clause" | "BSD 3-Clause" | "CC0"

export interface ModelSize {
  readonly id: string
  readonly label: string
  readonly quality: "Best" | "Very close to full" | "Good" | "Visible loss"
  readonly repository: string
  readonly revision: string
  readonly path: string
  readonly bytes: number
  readonly sha256: string
  /** The ComfyUI node that loads it. GGUF loaders come from an add-on. */
  readonly loader: string
}

export interface CatalogModel {
  readonly id: string
  readonly name: string
  /** What it does, in a word or two. */
  readonly tag: string
  /** Year and month, when known. */
  readonly released: string | null
  readonly license: OpenLicense
  readonly maker: string
  readonly publisher: string
  readonly description: string
  /** ComfyUI's name for the folder its files belong in. */
  readonly kind: string
  /** For a model that makes pictures: what it can't do without. */
  readonly partners?: ModelPartners
  /** Best quality first. */
  readonly sizes: readonly [ModelSize, ...ModelSize[]]
}

const zImage = { repository: "Comfy-Org/z_image_turbo", revision: "6fc90a3b1b653e935a0d175e260736de25b84df5" } as const
const klein = { repository: "black-forest-labs/FLUX.2-klein-4B-fp8", revision: "5b4408e59397a4a37ccb46afe426d8ed86379441" } as const
const kleinGguf = { repository: "unsloth/FLUX.2-klein-4B-GGUF", revision: "a09d5bb51ac4000ccd9643d10e9db3ed14200508", loader: GGUF_LOADER } as const
const zImageGguf = { repository: "unsloth/Z-Image-Turbo-GGUF", revision: "b40f712c569ecfff42f2307dcc43399ae1d71318", loader: GGUF_LOADER } as const

/**
 * Every model Magnitude offers. Licenses were read by hand, the original model's included when the files are a
 * repackaged copy. `scripts/check-catalog.ts` compares the rest with Hugging Face.
 */
export const catalog: ReadonlyArray<CatalogModel> = [
  {
    id: "z-image-turbo", name: "Z-Image-Turbo", tag: "Text to image", released: "2025-11", license: "Apache 2.0",
    maker: "Alibaba Tongyi", publisher: "Comfy-Org", description: "Fast image model that draws readable text", kind: "diffusion_models",
    partners: { decoder: "flux-decoder", textEncoderType: "lumina2" },
    sizes: [
      { ...zImage, id: "full", label: "Full", quality: "Best", loader: "UNETLoader", path: "split_files/diffusion_models/z_image_turbo_bf16.safetensors", bytes: 12309866400, sha256: "2407613050b809ffdff18a4ac99af83ea6b95443ecebdf80e064a79c825574a6" },
      { ...zImageGguf, id: "q8", label: "Q8", quality: "Very close to full", path: "z-image-turbo-Q8_0.gguf", bytes: 7224707136, sha256: "f163d60b0eb427469510b8226243d196574a18139a2e40c017409cfbda95ecfe" },
      { ...zImage, id: "int8", label: "Int8", quality: "Very close to full", loader: "UNETLoader", path: "split_files/diffusion_models/z_image_turbo_int8_convrot.safetensors", bytes: 6201001296, sha256: "be517ebd47c912a5626a588e1aeea43e6be4a43c0cdcd2b48a2a780d9f358635" },
      { ...zImage, id: "nvfp4", label: "Nvfp4", quality: "Good", loader: "UNETLoader", path: "split_files/diffusion_models/z_image_turbo_nvfp4.safetensors", bytes: 4509509600, sha256: "a553c889dbcb910de4c98293237573219a37007c1074a3f04576646a088bd5c8" },
      { ...zImageGguf, id: "q4", label: "Q4", quality: "Good", path: "z-image-turbo-Q4_K_M.gguf", bytes: 3850130496, sha256: "4ab6bceb1f0b82c9e725f123848018eac662a6fc1d467c019e13e701afb7b55c" },
      { ...zImageGguf, id: "q2", label: "Q2", quality: "Visible loss", path: "z-image-turbo-Q2_K.gguf", bytes: 2311895616, sha256: "84e9fc7512a783b07b86fa7f096ed0a27d33b1649e3da352bf5303775e6571b3" },
    ],
  },
  {
    id: "qwen3-4b", name: "Qwen3 4B", tag: "Text encoder", released: "2025-04", license: "Apache 2.0",
    maker: "Alibaba Qwen", publisher: "Comfy-Org", description: "Reads your prompt", kind: "text_encoders",
    sizes: [
      { ...zImage, id: "full", label: "Full", quality: "Best", loader: "CLIPLoader", path: "split_files/text_encoders/qwen_3_4b.safetensors", bytes: 8044982048, sha256: "6c671498573ac2f7a5501502ccce8d2b08ea6ca2f661c458e708f36b36edfc5a" },
      { ...zImage, id: "fp8", label: "Fp8", quality: "Very close to full", loader: "CLIPLoader", path: "split_files/text_encoders/qwen_3_4b_fp8_mixed.safetensors", bytes: 5631994051, sha256: "72450b19758172c5a7273cf7de729d1c17e7f434a104a00167624cba94f68f15" },
      { ...zImage, id: "fp4", label: "Fp4", quality: "Good", loader: "CLIPLoader", path: "split_files/text_encoders/qwen_3_4b_fp4_mixed.safetensors", bytes: 3479416193, sha256: "7ca32dcf07dfe7692945d80fff86e3a74cb83c6206b9b223ac6836b939bb85d6" },
    ],
  },
  {
    // Byte for byte the decoder in black-forest-labs/FLUX.1-schnell, which is Apache 2.0.
    id: "flux-decoder", name: "Image decoder", tag: "Decoder", released: null, license: "Apache 2.0",
    maker: "Black Forest Labs", publisher: "Comfy-Org", description: "Turns the result into a picture", kind: "vae",
    sizes: [
      { ...zImage, id: "full", label: "Full", quality: "Best", loader: "VAELoader", path: "split_files/vae/ae.safetensors", bytes: 335304388, sha256: "afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38" },
    ],
  },
  {
    id: "flux2-klein-4b", name: "FLUX.2 klein 4B", tag: "Edits images", released: "2026-01", license: "Apache 2.0",
    maker: "Black Forest Labs", publisher: "Black Forest Labs", description: "Changes a picture as you describe", kind: "diffusion_models",
    partners: { decoder: "flux2-decoder", textEncoderType: "flux2" },
    sizes: [
      { ...kleinGguf, id: "q8", label: "Q8", quality: "Very close to full", path: "flux-2-klein-4b-Q8_0.gguf", bytes: 4300644928, sha256: "24a812e8f9b640e21c784164ea48571d8017ca22873696f4badeeabb006d509c" },
      { ...klein, id: "fp8", label: "Fp8", quality: "Very close to full", loader: "UNETLoader", path: "flux-2-klein-4b-fp8.safetensors", bytes: 4070624520, sha256: "97ed34fe0567e436200f2faee3939b88f2b5d99f8af2a4dc16532c4245c0ccb6" },
      { ...kleinGguf, id: "q4", label: "Q4", quality: "Good", path: "flux-2-klein-4b-Q4_K_M.gguf", bytes: 2604311104, sha256: "0b25d143c8469b342bc5af3bce92b783bf6b0636d285f7b2f75e38af63af9a15" },
      { ...kleinGguf, id: "q2", label: "Q2", quality: "Visible loss", path: "flux-2-klein-4b-Q2_K.gguf", bytes: 1827807808, sha256: "681423838cec5788fb2d6227a2d79a254f72cebba75806811fb408181970eaef" },
    ],
  },
  {
    id: "flux2-decoder", name: "FLUX.2 image decoder", tag: "Decoder", released: null, license: "Apache 2.0",
    maker: "Black Forest Labs", publisher: "Comfy-Org", description: "Turns the result into a picture", kind: "vae",
    sizes: [
      { repository: "Comfy-Org/Flux-2-Klein-4B", revision: "5b3abca5c0dc1ecd4eaf3340868d09063fc1c965", id: "full", label: "Full", quality: "Best", loader: "VAELoader", path: "split_files/vae/flux2-vae.safetensors", bytes: 336211292, sha256: "868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3" },
    ],
  },
  {
    id: "real-esrgan-x4plus", name: "Real-ESRGAN x4plus", tag: "Upscaler", released: null, license: "BSD 3-Clause",
    maker: "Xintao Wang", publisher: "Comfy-Org", description: "Enlarges a picture and keeps it sharp", kind: "upscale_models",
    sizes: [
      { repository: "Comfy-Org/Real-ESRGAN_repackaged", revision: "5fd49b7b278836f48af63ecd314d0f98ab336105", id: "full", label: "Full", quality: "Best", loader: "UpscaleModelLoader", path: "RealESRGAN_x4plus.safetensors", bytes: 66857836, sha256: "37f9a931c215f040aa6d50f711f2cb115f713c46df1d0d6469a8bd7bfe9a60bb" },
    ],
  },
]

/** The name a file keeps on disk, as its publisher named it. */
export const fileNameOf = ({ path }: ModelSize): string => path.slice(path.lastIndexOf("/") + 1)

export const findSize = (model: string, size: string, models: ReadonlyArray<CatalogModel> = catalog): Option.Option<{ readonly model: CatalogModel; readonly size: ModelSize }> => {
  const found = models.find(({ id }) => id === model)
  const chosen = found?.sizes.find(({ id }) => id === size)
  return found === undefined || chosen === undefined ? Option.none() : Option.some({ model: found, size: chosen })
}

export const filesOf = (models: ReadonlyArray<CatalogModel>): KnownFiles => (model, size) =>
  Option.map(findSize(model, size, models), ({ model, size }) => ({ filename: fileNameOf(size), loader: size.loader, partners: model.partners }))
export const catalogFiles: KnownFiles = filesOf(catalog)
