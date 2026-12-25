import type { ApiGraph, GraphLink, WorkflowFile, WorkflowStepId } from "@magnitudedev/acn-protocol"

export interface StepParts {
  readonly nodes: ApiGraph
  readonly files: ReadonlyArray<WorkflowFile>
  /** What the workflow's output takes instead of `source`. */
  readonly result: GraphLink
}

/** Marks a step's nodes, so the step can be found and taken out again. */
export const stepPrefix = (step: WorkflowStepId) => `step-${step}-`

/** Tested groups of nodes, using only what ships with ComfyUI. Each takes pictures from `source`. */
export const workflowSteps: Readonly<Record<WorkflowStepId, { readonly label: string; readonly build: (source: GraphLink) => StepParts }>> = {
  sharpen: {
    label: "Sharpen",
    build: source => ({
      nodes: { "step-sharpen-1": { class_type: "ImageSharpen", inputs: { image: source, sharpen_radius: 1, sigma: 1, alpha: 0.5 } } },
      files: [],
      result: ["step-sharpen-1", 0],
    }),
  },
  upscale: {
    label: "Upscale",
    build: source => ({
      nodes: {
        "step-upscale-1": { class_type: "UpscaleModelLoader", inputs: {} },
        "step-upscale-2": { class_type: "ImageUpscaleWithModel", inputs: { upscale_model: ["step-upscale-1", 0], image: source } },
        // The model always enlarges four times, so this sets the final amount: 0.5 of it is twice the original.
        "step-upscale-3": { class_type: "ImageScaleBy", inputs: { image: ["step-upscale-2", 0], upscale_method: "lanczos", scale_by: 0.5 } },
      },
      files: [{ _tag: "Listed", id: "step-upscale", at: { node: "step-upscale-1", input: "model_name" }, model: "real-esrgan-x4plus", size: "full" }],
      result: ["step-upscale-3", 0],
    }),
  },
}
