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

## AI Auto Edit (multi-clip, one prompt)

Open **AI Auto Edit** from the landing page (or go to `/#/auto-edit`). Upload one long video or many clips, plus photos and an optional music track. Then describe the finished video in one prompt. The server runs a pipeline built on NVIDIA NIM models:

| Stage | What happens | Model |
| --- | --- | --- |
| Watch | FFmpeg detects shot changes and samples frames into contact sheets. The vision model logs each shot: what is in it, shot type, quality, energy, and any problems. It also notes burned-in captions and on-screen text. | `nemotron-3.5-super-vl-120b-a12b` |
| Listen | Speech is split on silences and transcribed with timings. Pauses are mapped, and music tracks are recognised and their tempo and beat grid detected. | `nemotron-3-nano-omni-30b-a3b-reasoning` |
| Direct | The director model receives the full footage log and your brief, then writes an edit decision list (EDL): clip order, in/out points, speed, transitions, camera motion, text overlays, captions, color look, music and mix. The EDL is validated and clamped before rendering. If the model fails, a retry and then a smaller fallback model are used. | `nemotron-3-ultra-550b-a55b` |
| Render | FFmpeg conforms every shot to the target format (crop or blurred-background fit), applies motion, speed and grade, and joins shots with crossfade transitions. It burns in animated captions and titles, ducks the music under speech, snaps cuts to the beat, and normalises loudness (-14 LUFS by default). | FFmpeg |

After the first render, follow-up prompts such as "make it faster" or "turn off captions" revise the existing edit. Footage analysis is cached, so revisions only re-run the director and the render. Every version is kept, and you can download the MP4, the `.srt` captions and the `.json` edit plan.

Run it with the same two terminals as above (`npm run api` and `npm run dev`). **FFmpeg and ffprobe must be installed and on PATH.** Uploaded media is stored under `.autoedit-data/` on the API server and is sent to NVIDIA's API only as small frame contact sheets and speech audio chunks. Projects are deleted after 72 hours. See `.env.example` for optional settings (models, self-hosted NIM URL, NVENC encoding). The local-only rule above still applies: this server has no authentication, so put it behind login and rate limits before exposing it publicly.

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
