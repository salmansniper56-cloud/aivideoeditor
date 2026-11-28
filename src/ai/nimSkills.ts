export type NimModelId = "qwen-image-edit-2511" | "flux-3-image-klein";

export const NIM_MODELS: {
  id: NimModelId;
  name: string;
  capability: string;
}[] = [
  {
    id: "qwen-image-edit-2511",
    name: "Qwen Image Edit 2511",
    capability: "Prompt-led edits with up to 3 input images",
  },
  {
    id: "flux-3-image-klein",
    name: "FLUX.3 Image Klein",
    capability: "Prompt-led edits with up to 8 input images",
  },
];

export type NimEditingSkill = {
  id: string;
  name: string;
  summary: string;
  recommendedModel: NimModelId;
  guidance: string;
  example: string;
};

export const NIM_EDITING_SKILLS: NimEditingSkill[] = [
  {
    id: "cinematic-lighting",
    name: "Cinematic lighting",
    summary: "Shape light, atmosphere, and contrast while protecting the subject.",
    recommendedModel: "qwen-image-edit-2511",
    guidance:
      "Act as a professional cinematographer and colorist. Make a deliberate, cohesive lighting change with realistic light direction, natural skin tones, controlled highlights, and preserved shadow detail.",
    example: "Give this portrait a warm late-afternoon key light with soft, natural shadows.",
  },
  {
    id: "portrait-retouch",
    name: "Portrait retouch",
    summary: "Refine a portrait without losing identity or natural skin texture.",
    recommendedModel: "qwen-image-edit-2511",
    guidance:
      "Retouch as a professional portrait photographer. Keep the person's identity, expression, facial structure, and age unchanged. Make subtle, realistic refinements and preserve pores, hair detail, and natural skin texture.",
    example: "Gently even the skin tone and soften temporary blemishes; keep the result natural.",
  },
  {
    id: "product-campaign",
    name: "Product campaign",
    summary: "Create polished commercial lighting and a clean product setting.",
    recommendedModel: "flux-3-image-klein",
    guidance:
      "Art-direct a polished commercial product photograph. Preserve the product's exact shape, proportions, material, colors, and any visible brand marks or label text. Use believable reflections, contact shadows, and studio lighting.",
    example: "Place the product on a dark slate surface with a soft rim light and a minimal charcoal background.",
  },
  {
    id: "background-direction",
    name: "Background direction",
    summary: "Change the environment while maintaining believable edges and perspective.",
    recommendedModel: "qwen-image-edit-2511",
    guidance:
      "Edit the requested background as a professional photo compositor. Keep the main subject's identity, silhouette, pose, and details intact. Match perspective, depth of field, ambient color, and light direction so the composite looks photographic.",
    example: "Replace the background with a quiet modern studio in soft daylight.",
  },
  {
    id: "editorial-art-direction",
    name: "Editorial art direction",
    summary: "Apply a considered editorial look without unintended subject changes.",
    recommendedModel: "flux-3-image-klein",
    guidance:
      "Art-direct a refined editorial photograph with intentional composition, a restrained palette, coherent materials, and realistic texture. Preserve the original subject and all unrelated details; do not add lettering, logos, or extra objects unless requested.",
    example: "Give this image a clean, high-end magazine look with muted olive and cream tones.",
  },
];

export function buildNimEditPrompt(skill: NimEditingSkill, instruction: string) {
  const requestedEdit = instruction.trim();
  if (!requestedEdit) return "";

  return [
    skill.guidance,
    `Requested edit: ${requestedEdit}`,
    "Keep the original framing and all unrelated details unchanged. Avoid artifacts, unintended text, extra limbs, distorted geometry, and overprocessed surfaces. Produce a polished, photorealistic result unless the requested style calls for another medium.",
  ].join("\n\n");
}
