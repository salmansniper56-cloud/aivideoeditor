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

The API server binds to localhost, accepts planning requests only from a local FrameCut origin, and proxies streamed NIM responses into a validated edit plan. This API has no user authentication and is intended for local development only. Do not expose it publicly; a deployed app needs a secured server endpoint and usage limits. Never expose the NVIDIA key to the browser.

## Local maintainer agent

Open `/#/admin` locally. It is FrameCut's supervised maintainer agent: it reads the project, plans the work with NVIDIA Nemotron, edits source files, checks its changes, and can install a package or download a development dependency when you approve the command. This is for developing FrameCut itself — for example, you can ask it to add a PDF/Word export workflow, a new video-editing capability, or a new connected service.

Start it with `npm run admin` and then `npm run dev`. The first terminal prints an admin token. It has no artificial per-task step cap by default (`ADMIN_MAX_STEPS=0`). Every shell command is presented for approval by default, every changed file is backed up, and each completed turn can be undone. If you intentionally want unattended local development, set `ADMIN_AUTO_RUN_COMMANDS=true` in the local `.env`. The agent deliberately runs only on the computer where the repository exists. Never expose this route to public visitors: arbitrary project editing and package installation require a per-user sandbox, authentication, limits, and an audit trail before they can be offered as a hosted feature.

## Hosted editor chat (Vercel)

The public Vercel site uses the same-origin functions in `api/status.mjs` and `api/agent.mjs`; the local API server above is not exposed. The hosted chat fails closed unless its NVIDIA secret, allowed origins, and Upstash Redis rate limiter are configured.

In the Vercel project settings, add these **server-side** environment variables for Production, then redeploy:

- `NVIDIA_API_KEY`: a newly rotated NVIDIA key. Do not use a `VITE_` variable for secrets.
- `FRAMECUT_ALLOWED_ORIGINS`: `https://onlinepakistan.live,https://www.onlinepakistan.live`
- Upstash Redis credentials: the Vercel Marketplace integration's `KV_REST_API_URL` / `KV_REST_API_TOKEN`, or `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`.
- `NVIDIA_MODEL_ID` or `EDITOR_AGENT_MODEL` (optional): override the default model.

Leave `VITE_API_URL` unset so the browser calls the same-origin Vercel functions. The public chat is limited to 10 requests per IP per hour, 50 per IP per rolling 24 hours, and 500 total requests per rolling 24 hours. If Upstash or any required environment variable is unavailable, the hosted endpoint rejects AI requests rather than using the NVIDIA key without limits. These functions cover editor chat only; Auto Edit, Admin, Learning, stock search, and other API features still require their own secured backend deployment.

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

### Pexels stock media search

AI Auto Edit can search Pexels for licensed stock photos and videos. Set `PEXELS_API_KEY` in `.env` using a key from [Pexels API](https://www.pexels.com/api/), then restart `npm run api`. Search results link to the source and creator; click **Add** to explicitly import an asset into the local project. Imported assets are limited to 300 MB and kept with the project, which is deleted after the configured retention period. Review the [Pexels license](https://www.pexels.com/license/) before using assets. Pexels search does not provide music; add audio from your device. The API key remains on the server and is never sent to the browser. The API server is local-development only and must not be exposed publicly without authentication and rate limits.

## AI Learning (self-improving editor)

While `npm run api` is running, FrameCut keeps studying video editing on its own. Every few hours (or when you press **Learn now** on the **AI Learning** page, `/#/learning`) it searches the web for editing and video-generation topics, reads a few text articles, and asks a NIM model to pull out what is useful:

| What it learns | What happens to it |
| --- | --- |
| Editing techniques (pacing, hooks, transitions, audio, captions…) | Stored in the playbook and added to the AI director's instructions on every new auto-edit. Low-confidence tips start switched off. |
| Color looks (FFmpeg filter chains) | Tested on a generated clip with FFmpeg; if they work, the director and renderer can use them immediately. |
| Missing features | Drafted as a code change to `server/autoedit/director.mjs` / `render.mjs`. You review the diff and press **Apply**; the change is syntax- and import-checked, undone automatically if it fails, and can be rolled back. Restart `npm run api` afterwards. |

Web pages are treated as untrusted text: the learner reads only HTML/plain-text pages, never downloads or runs files, and never changes code without your approval. Changes that add network access, child processes, file writes or environment-variable access are blocked from one-click apply. Search uses DuckDuckGo with no key (best effort); set `BRAVE_SEARCH_API_KEY` or `TAVILY_API_KEY` for reliable results. Everything learned lives in `.framecut-learning/knowledge.json`; see `.env.example` for settings.

## Admin agent (talk to the AI that edits FrameCut)

Run `npm run admin` instead of `npm run api` (it starts the API server for you), keep `npm run dev` running, and open **Admin** in the top menu (`/#/admin`). Paste the admin token printed in the terminal the first time.

Chat with the agent like a developer on your team: ask questions about the code, or tell it what to add. It reads the project, edits files while you watch, type-checks its work and fixes errors, restarts the API server after server changes (frontend changes hot-reload), and can run commands such as `npm install` (you approve each one unless you tick **Run commands without asking**). Every message that changed files has an **Undo these changes** button; backups are kept in `.framecut-learning/admin-backups/`. The agent's file tools cannot open `.env`, so your API keys are not sent to the model.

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

The single-file editor processes media in the browser. In AI Auto Edit, files (including selected Pexels assets) are stored by the local API server under `.autoedit-data/`; when Nemotron is configured, small frame contact sheets and speech audio chunks are sent to NVIDIA for analysis. Pexels search terms are sent to the Pexels API, and the API key remains on the server. Speech-model code and weights may be downloaded from Hugging Face on first transcription, and the face-detection model is downloaded from Google on first face-tracking use. Browser codec support varies, and large media may require significant memory. Cloud projects and collaboration are deferred.
