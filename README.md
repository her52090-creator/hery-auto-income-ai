# Hery AI Video Generator V1.0

A self-hosted web dashboard for sending text-to-video and image-to-video workflows to an open-source model running on a machine controlled by the owner. No hosted third-party video-generation API is used.

## Important reality check
This ZIP contains the web application and its local ComfyUI connector. It does **not** contain the large AI model weights or a ready-to-run GPU machine. With only an Android phone and no GPU computer/server, the website can be viewed but cannot generate AI video. A GPU-capable computer or a GPU server that you administer is required.

## Architecture
- Web UI: this project (`Node.js`).
- Local inference engine: ComfyUI running on the same machine.
- Model: install an open-source video model such as Wan 2.1 separately.
- Video generation is performed locally/on your own server, not by a third-party video API provider.

## Requirements
- Node.js 20+
- ComfyUI installed and running at `http://127.0.0.1:8188` (or change `COMFYUI_URL`)
- A compatible video model and its required custom nodes/workflow installed in ComfyUI
- GPU with enough VRAM for the selected model

Wan 2.1 official repository: https://github.com/Wan-Video/Wan2.1
The official project describes T2V-1.3B as requiring about 8.19 GB VRAM and supports 480p; actual requirements depend on settings, optimizations, and workflow. See the official repository before choosing hardware.

## Run the web app
1. Extract this ZIP on the same computer/server that runs ComfyUI.
2. Open a terminal in this folder.
3. Run `npm install`.
4. Copy `.env.example` to `.env`.
5. Set `COMFYUI_URL=http://127.0.0.1:8188` (or your own private LAN address).
6. Run `npm start`.
7. Open `http://localhost:3001`.

## Connect a workflow
1. In ComfyUI, prepare and test a Wan text-to-video or image-to-video workflow.
2. Export it in **API format** (not the normal UI workflow format).
3. Paste its JSON into the workflow field in this app.
4. Find the node ID and input field that receives the prompt; enter them in advanced settings. For image-to-video, also enter the image loader node ID and its image input name.
5. Upload a reference image for image-to-video and click Start.

The workflow format and node names vary by model and custom nodes. This app deliberately lets you supply the API workflow rather than pretending one universal workflow fits every ComfyUI installation.

## Security
- Server binds to 127.0.0.1 by default.
- Keep ComfyUI and this app on a trusted machine/network. Do not expose either directly to the public internet.
- For remote use, add authentication, HTTPS, CSRF protections, upload limits, queue limits, and secure access controls before deployment.
- Uploaded images are sent to your configured ComfyUI server.
- Do not put secrets or passwords into prompts or workflow files.

## HERY AI Auto Pilot (Cloudflare Worker)

The Auto Pilot reads channel statistics using the connected YouTube read-only permission, runs on the configured hourly schedule (07:00–20:00 WIB), and places recommendations in an approval queue. Approval only marks a recommendation as approved; it does not publish or upload anything.

Content drafts can use the optional Cloudflare Workers AI binding:
- Wrangler binding name: `AI` (declared in `wrangler.jsonc`).
- Model configured in code: `@cf/meta/llama-3.1-8b-instruct`.
- If the AI binding or model call is unavailable, the app falls back to clearly labeled template drafts.
- Review generated titles, descriptions, tags, prompts, copyright, and factual claims before using them.

The Auto Pilot does not currently generate video files or upload/publish to YouTube. The separate local ComfyUI generator requires a GPU-capable computer/server and a configured model workflow as described above.
