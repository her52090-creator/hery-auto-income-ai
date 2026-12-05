require("dotenv").config();
const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const app = express();
const PORT = Number(process.env.PORT || 3001);
const COMFY = (process.env.COMFYUI_URL || "http://127.0.0.1:8188").replace(/\/$/, "");
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });
app.use(express.json({ limit: "15mb" }));
// Serve only the app entry point at /; keep other project files private.
app.get("/", (_req, res) => res.sendFile(path.join(__dirname, "index.html")));
app.use("/assets", express.static(path.join(__dirname, "public")));
const jobs = new Map();

async function comfyFetch(route, options={}) {
  const r = await fetch(COMFY + route, options);
  if (!r.ok) {
    const body = await r.text().catch(()=> "");
    throw new Error(`ComfyUI ${r.status}: ${body.slice(0,500) || r.statusText}`);
  }
  return r;
}
app.get("/api/health", async (_req,res) => {
  try {
    const r = await comfyFetch("/system_stats");
    const data = await r.json();
    res.json({ app:true, engine:true, comfy:data });
  } catch(e) {
    res.status(503).json({ app:true, engine:false, error:e.message,
      message:"Mesin model lokal belum tersambung. Jalankan ComfyUI pada komputer/server milik sendiri." });
  }
});
app.post("/api/generate", upload.single("image"), async (req,res) => {
  try {
    const prompt = String(req.body.prompt || "").trim();
    if (!prompt) return res.status(400).json({error:"Prompt wajib diisi."});
    let workflow;
    try { workflow = JSON.parse(req.body.workflow || ""); }
    catch { return res.status(400).json({error:"Workflow API JSON tidak valid."}); }
    if (!workflow || typeof workflow !== "object" || Array.isArray(workflow))
      return res.status(400).json({error:"Workflow harus berupa object JSON ComfyUI API."});
    const promptNodeId = String(req.body.promptNodeId || "");
    const promptInputName = String(req.body.promptInputName || "text");
    if (promptNodeId) {
      if (!workflow[promptNodeId]?.inputs) return res.status(400).json({error:"Node prompt tidak ditemukan dalam workflow."});
      workflow[promptNodeId].inputs[promptInputName] = prompt;
    }
    if (req.file) {
      const imageNodeId = String(req.body.imageNodeId || "");
      const imageInputName = String(req.body.imageInputName || "image");
      if (!imageNodeId || !workflow[imageNodeId]?.inputs)
        return res.status(400).json({error:"Isi ID node gambar yang menerima input foto."});
      const form = new FormData();
      form.append("image", new Blob([req.file.buffer], {type:req.file.mimetype}), req.file.originalname || "input.png");
      form.append("type", "input");
      form.append("overwrite", "true");
      const uploaded = await comfyFetch("/upload/image", {method:"POST", body:form});
      const imageData = await uploaded.json();
      workflow[imageNodeId].inputs[imageInputName] = imageData.name;
    }
    const clientId = crypto.randomUUID();
    const queued = await comfyFetch("/prompt", {
      method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({prompt:workflow, client_id:clientId})
    });
    const result = await queued.json();
    if (result.error) return res.status(400).json({error:JSON.stringify(result.error)});
    const id = result.prompt_id;
    jobs.set(id,{id,status:"queued",createdAt:Date.now(),clientId});
    res.json({promptId:id,status:"queued"});
  } catch(e) {
    res.status(502).json({error:e.message || "Gagal mengirim pekerjaan ke mesin AI lokal."});
  }
});
app.get("/api/jobs/:id", async (req,res) => {
  try {
    const r = await comfyFetch("/history/" + encodeURIComponent(req.params.id));
    const history = await r.json();
    const item = history[req.params.id];
    if (!item) return res.json({status:"processing"});
    const outputs = [];
    for (const node of Object.values(item.outputs || {})) {
      for (const v of (node.videos || [])) outputs.push({...v, mediaType:"video"});
      for (const v of (node.gifs || [])) outputs.push({...v, mediaType:"video"});
      for (const v of (node.images || [])) outputs.push({...v, mediaType:"image"});
    }
    const status = item.status?.status_str === "error" ? "error" : "completed";
    res.json({status, outputs, error: status==="error" ? "Proses model gagal. Periksa terminal ComfyUI." : undefined});
  } catch(e) { res.status(502).json({error:e.message}); }
});
app.get("/api/output", async (req,res) => {
  try {
    const params = new URLSearchParams({
      filename:String(req.query.filename || ""),
      subfolder:String(req.query.subfolder || ""),
      type:String(req.query.type || "output")
    });
    if (!req.query.filename) return res.status(400).send("filename wajib");
    const r = await comfyFetch("/view?" + params.toString());
    res.setHeader("Content-Type",r.headers.get("content-type") || "application/octet-stream");
    res.setHeader("Content-Disposition","inline");
    const bytes = Buffer.from(await r.arrayBuffer());
    res.send(bytes);
  } catch(e) { res.status(502).send(e.message); }
});
app.listen(PORT, "127.0.0.1", ()=>console.log(`HERY AUTO INCOME AI V3: http://127.0.0.1:${PORT}`));
