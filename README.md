# FrameCut

FrameCut is a browser video and photo editor. Media analysis and editing stay local; an optional NVIDIA Nemotron API can translate prompts into validated edit plans.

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

## NVIDIA Nemotron agent (optional)

The editor can use `nvidia/nemotron-3-ultra-550b-a55b` through NVIDIA's OpenAI-compatible API. The browser sends the prompt and limited editor metadata to the local API server; video, audio, and image files are not sent. The server validates the model's plan against FrameCut's supported edit operations before the editor applies it. Without a configured API server, the existing local planner remains available. The planner uses built-in editor operations; it does not download or run arbitrary skills.

1. Copy `.env.example` to `.env` and set `NVIDIA_API_KEY` to a newly rotated key. Never put the key in frontend code or commit `.env`.
2. In one terminal, run `npm run api`.
3. In another terminal, run `npm run dev`.

The API server binds to localhost, accepts planning requests only from a local FrameCut origin, and proxies streamed NIM responses into a validated edit plan. This API has no user authentication and is intended for local development only. Do not expose it publicly; a deployed app needs an authenticated server endpoint and usage limits. Never expose the NVIDIA key to the browser.

## Editor capabilities

- Import a local video or image and analyze it in the browser.
- Extract AAC audio from MP4/MOV files locally with WebCodecs when the browser supports the codec.
- Prompt the local editor to remove pauses, choose highlights, reframe, add word-timed captions, title clips, change pacing, grade color, and adjust audio.
- Apply basic audio cleanup (high-pass filtering and gentle compression); this cannot reconstruct audio that was clipped or otherwise permanently damaged.
- Track a detected face locally and animate the crop to follow it through the video.
- Edit timeline segments, captions, titles, color, and audio with undo/redo.
- Preview and export photo/video edits in browser-supported formats.
- Run faster speech transcription locally; the first transcription can download a compact speech model from Hugging Face.
- Open the NVIDIA NIM photo skills panel to prepare professional prompts for cinematic lighting, portrait retouching, product campaigns, background direction, and editorial art direction.
- Choose Qwen Image Edit 2511 or FLUX.3 Image Klein as the intended image-edit model and copy the composed prompt.

## NVIDIA NIM photo skills

The photo skills panel prepares and copies prompts for Qwen Image Edit 2511 or FLUX.3 Image Klein. Image upload and NIM image-edit inference are not connected yet. The model names and input-image limits follow NVIDIA's [Visual GenAI image-editing API documentation](https://docs.nvidia.com/nim/visual-genai/latest/api/openai-image-editing.html).

## Privacy and limitations

Video and image analysis/editing run in the browser. Source media is not uploaded by the current app. If Nemotron is configured, prompts and limited edit metadata are sent to NVIDIA; the media remains local. Speech-model code and weights may be downloaded from Hugging Face on first transcription, and the face-detection model is downloaded from Google on first face-tracking use. Browser codec support varies, and large media may require significant memory. Cloud projects and collaboration are deferred.
