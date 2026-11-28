# FrameCut

FrameCut is a local-first browser video and photo editor. It uses a semantic, prompt-driven local editing agent for supported timeline operations, with NVIDIA NIM image-editing prompt skills prepared for a future secure API integration.

## Run locally

Requirements: Node.js 20.19+ and desktop Chrome or Microsoft Edge.

```bash
npm install
npm run dev
```

Use the local URL printed by Vite. Verify a production build with:

```bash
npm run build
```

## Editor capabilities

- Import a local video or image and analyze it in the browser.
- Extract AAC audio from MP4/MOV files locally with WebCodecs when the browser supports the codec.
- Prompt the local editor to remove pauses, choose highlights, reframe, add word-timed captions, title clips, change pacing, grade color, and adjust audio.
- Track a detected face locally and animate the crop to follow it through the video.
- Edit timeline segments, captions, titles, color, and audio with undo/redo.
- Preview and export photo/video edits in browser-supported formats.
- Run faster speech transcription locally; the first transcription can download a compact speech model from Hugging Face.
- Open the NVIDIA NIM photo skills panel to prepare professional prompts for cinematic lighting, portrait retouching, product campaigns, background direction, and editorial art direction.
- Choose Qwen Image Edit 2511 or FLUX.3 Image Klein as the intended image-edit model and copy the composed prompt.

## NVIDIA NIM status

The local editing agent does not call an LLM or NVIDIA NIM. NIM image upload and inference are not connected yet; the skills panel only prepares and copies prompts, and does not upload media. Do not put an NVIDIA API key in browser code or source control. The model names and input-image limits follow NVIDIA's [Visual GenAI image-editing API documentation](https://docs.nvidia.com/nim/visual-genai/latest/api/openai-image-editing.html).

## Privacy and limitations

Video and image analysis/editing run in the browser. Source media is not uploaded by the current app. Speech-model code and weights may be downloaded from Hugging Face on first transcription, and the face-detection model is downloaded from Google on first face-tracking use. Browser codec support varies, and large media may require significant memory. Cloud projects, collaboration, and actual NIM API calls are deferred.
