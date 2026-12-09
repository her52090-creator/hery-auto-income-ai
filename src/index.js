
const COOKIE = "hery_admin";
const REDIRECT_URI =
  "https://hery-auto-income-ai.her52090.workers.dev/oauth/callback";

const enc = new TextEncoder();

function randomHex(length = 32) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return [...bytes].map(x => x.toString(16).padStart(2, "0")).join("");
}

function b64(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  s += "=".repeat((4 - s.length % 4) % 4);
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
}

async function sign(value, secret) {
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false, ["sign"]
  );
  return b64(new Uint8Array(
    await crypto.subtle.sign("HMAC", key, enc.encode(value))
  ));
}

function cookieValue(request) {
  const cookies = request.headers.get("Cookie") || "";
  const item = cookies.split(";").map(x => x.trim())
    .find(x => x.startsWith(COOKIE + "="));
  return item ? item.substring(COOKIE.length + 1) : "";
}

async function getSession(request, env) {
  const value = cookieValue(request);
  const parts = value.split(".");
  if (parts.length !== 2) return null;

  const [sid, signature] = parts;
  const expected = await sign(sid, env.TOKEN_ENCRYPTION_KEY);

  if (signature !== expected) return null;

  const exists = await env.HERY_KV.get("session:" + sid);
  return exists ? sid : null;
}

async function encryptData(data, secret) {
  const rawKey = await crypto.subtle.digest("SHA-256", enc.encode(secret));
  const key = await crypto.subtle.importKey(
    "raw", rawKey, "AES-GCM", false, ["encrypt"]
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key, enc.encode(JSON.stringify(data))
  );

  return JSON.stringify({
    iv: b64(iv),
    data: b64(new Uint8Array(encrypted))
  });
}

async function decryptData(value, secret) {
  const record = JSON.parse(value);
  const rawKey = await crypto.subtle.digest("SHA-256", enc.encode(secret));
  const key = await crypto.subtle.importKey(
    "raw", rawKey, "AES-GCM", false, ["decrypt"]
  );
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(record.iv) },
    key, unb64(record.data)
  );
  return JSON.parse(new TextDecoder().decode(decrypted));
}

function escapeHTML(value) {
  return String(value || "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;",
    '"': "&quot;", "'": "&#39;"
  }[c]));
}

function page(title, content) {
  return new Response(`<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
body{font-family:Arial;background:#101827;color:white;padding:20px}
main{max-width:500px;margin:40px auto;background:#1e293b;padding:22px;border-radius:12px}
input,button{width:100%;padding:13px;margin:9px 0;box-sizing:border-box;border-radius:7px}
input{border:1px solid #475569;background:#0f172a;color:white}
button{background:#0284c7;color:white;border:0;cursor:pointer}
a{color:#38bdf8}
</style>
</head>
<body><main>${content}</main></body>
</html>`, {
    headers: { "Content-Type": "text/html; charset=utf-8" }
  });
}


async function heryAutoPilotLog(env, level, message, details = {}) {
  const key = "hery_auto_pilot_logs";
  let logs = [];
  try { logs = JSON.parse(await env.HERY_KV.get(key) || "[]"); } catch {}
  logs.unshift({ id: randomHex(8), at: new Date().toISOString(), level, message, details });
  await env.HERY_KV.put(key, JSON.stringify(logs.slice(0, 200)));
}

async function runHeryAutoPilot(env, runAt = new Date()) {
  if (!env.HERY_KV || !env.TOKEN_ENCRYPTION_KEY) {
    throw new Error("Binding HERY_KV atau TOKEN_ENCRYPTION_KEY belum tersedia.");
  }

  const jakartaParts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    hourCycle: "h23"
  }).formatToParts(runAt);
  const hour = Number(jakartaParts.find(part => part.type === "hour")?.value);
  if (!Number.isInteger(hour) || hour < 7 || hour > 20) {
    return { skipped: true, reason: "Di luar jadwal 07.00-20.00 WIB." };
  }

  const hourKey = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit"
  }).format(runAt);
  const lockKey = "hery_auto_pilot_run:" + hourKey;
  if (await env.HERY_KV.get(lockKey)) {
    return { skipped: true, reason: "Analisis pada jam ini sudah dijalankan." };
  }

  const stored = await env.HERY_KV.get("youtube_connection");
  if (!stored) throw new Error("Akun YouTube belum terhubung.");
  const record = await decryptData(stored, env.TOKEN_ENCRYPTION_KEY);
  if (!record.tokens?.access_token) throw new Error("Token YouTube tidak tersedia.");

  let accessToken = record.tokens.access_token;
  const api = (url) => fetch(url, {
    headers: { Authorization: "Bearer " + accessToken }
  });

  let channelResponse = await api(
    "https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&mine=true"
  );

  if (channelResponse.status === 401 && record.tokens.refresh_token) {
    const refreshResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        refresh_token: record.tokens.refresh_token,
        grant_type: "refresh_token"
      })
    });
    const refreshed = await refreshResponse.json();
    if (!refreshResponse.ok || !refreshed.access_token) {
      throw new Error("Pembaruan token Google gagal: " + (refreshed.error || "unknown"));
    }
    record.tokens = { ...record.tokens, ...refreshed, refresh_token: record.tokens.refresh_token };
    accessToken = record.tokens.access_token;
    await env.HERY_KV.put("youtube_connection",
      await encryptData(record, env.TOKEN_ENCRYPTION_KEY));
    channelResponse = await api(
      "https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&mine=true"
    );
  }

  const channelData = await channelResponse.json();
  if (!channelResponse.ok) {
    throw new Error(channelData.error?.message || "Gagal membaca channel YouTube.");
  }
  const channel = channelData.items?.[0];
  if (!channel) throw new Error("Channel YouTube tidak ditemukan.");

  const playlistId = channel.contentDetails?.relatedPlaylists?.uploads;
  let videos = [];
  if (playlistId) {
    // Ambil seluruh halaman playlist, bukan hanya 50 video pertama.
    let pageToken = "";
    const allVideoIds = [];
    for (let page = 0; page < 20; page++) {
      const params = new URLSearchParams({
        part: "snippet,contentDetails", playlistId, maxResults: "50"
      });
      if (pageToken) params.set("pageToken", pageToken);
      const playlistResponse = await api(
        "https://www.googleapis.com/youtube/v3/playlistItems?" + params
      );
      const playlistData = await playlistResponse.json();
      if (!playlistResponse.ok) {
        throw new Error(playlistData.error?.message || "Gagal membaca daftar video.");
      }
      allVideoIds.push(...(playlistData.items || [])
        .map(x => x.contentDetails?.videoId).filter(Boolean));
      pageToken = playlistData.nextPageToken || "";
      if (!pageToken) break;
    }

    // videos.list menerima maksimal 50 ID per permintaan.
    for (let offset = 0; offset < allVideoIds.length; offset += 50) {
      const ids = allVideoIds.slice(offset, offset + 50);
      const videoResponse = await api(
        "https://www.googleapis.com/youtube/v3/videos?" +
        new URLSearchParams({ part: "snippet,statistics", id: ids.join(",") })
      );
      const videoData = await videoResponse.json();
      if (!videoResponse.ok) {
        throw new Error(videoData.error?.message || "Gagal membaca statistik video.");
      }
      videos.push(...(videoData.items || []).map(v => ({
        id: v.id,
        title: v.snippet?.title || "Tanpa judul",
        publishedAt: v.snippet?.publishedAt || "",
        views: Number(v.statistics?.viewCount || 0),
        likes: Number(v.statistics?.likeCount || 0),
        comments: Number(v.statistics?.commentCount || 0)
      })));
    }
  }

  const sorted = [...videos].sort((a, b) => b.views - a.views);
  const totalViews = videos.reduce((sum, v) => sum + v.views, 0);
  const averageViews = videos.length ? Math.round(totalViews / videos.length) : 0;
  const best = sorted[0] || null;
  const low = sorted[sorted.length - 1] || null;
  const strategy = best
    ? [
        "Pelajari tema dan format video dengan performa tertinggi: " + best.title,
        "Buat 2-3 variasi ide baru dari tema tersebut; jangan menyalin video secara persis.",
        "Uji beberapa pilihan judul dan thumbnail, lalu bandingkan hasilnya pada analisis berikutnya."
      ]
    : ["Belum ada video yang dapat dianalisis. Unggah video terlebih dahulu, lalu jalankan analisis lagi."];

  const analysis = {
    id: "ap-" + Date.now() + "-" + randomHex(4),
    createdAt: new Date().toISOString(),
    status: "pending",
    channel: channel.snippet?.title || "",
    metrics: {
      subscribers: Number(channel.statistics?.subscriberCount || 0),
      channelViews: Number(channel.statistics?.viewCount || 0),
      videoCount: Number(channel.statistics?.videoCount || 0),
      analyzedVideos: videos.length,
      analyzedVideoViews: totalViews,
      averageViews
    },
    topVideo: best,
    lowestVideo: low,
    strategy,
    note: "Analisis berbasis data video terbaru yang tersedia melalui YouTube Data API. Rekomendasi bukan jaminan viral atau pendapatan."
  };

  const approvals = JSON.parse(await env.HERY_KV.get("hery_auto_pilot_approvals") || "[]");
  approvals.unshift(analysis);
  await env.HERY_KV.put("hery_auto_pilot_approvals", JSON.stringify(approvals.slice(0, 100)));
  await env.HERY_KV.put(lockKey, "done", { expirationTtl: 60 * 60 * 30 });
  await heryAutoPilotLog(env, "success", "Analisis YouTube selesai; menunggu persetujuan.", {
    analysisId: analysis.id, videos: videos.length, averageViews
  });
  return { success: true, analysis };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    if (path === "/api/status") {
      return Response.json({
        app: "HERY AUTO INCOME AI V3",
        status: "online"
      });
    }

    if (path === "/admin" && method === "GET") {
      return page("Login HERY AUTO INCOME AI", `
        <h2>HERY AUTO INCOME AI V3</h2>
        <p>Login Pengelola Aplikasi</p>
        <form id="login">
          <input id="password" type="password"
            placeholder="Password aplikasi" required>
          <button>LOGIN</button>
        </form>
        <p id="message"></p>
        <script>
        document.getElementById("login").onsubmit = async e => {
          e.preventDefault();
          const r = await fetch("/api/admin/login", {
            method:"POST",
            headers:{"Content-Type":"application/json"},
            body:JSON.stringify({
              password:document.getElementById("password").value
            })
          });
          const d = await r.json();
          if(d.success) location.href="/oauth/login";
          else document.getElementById("message").textContent =
  "HTTP " + r.status + " | " + JSON.stringify(d);
        };
        </script>
      `);
    }

    if (path === "/api/admin/login" && method === "POST") {
      if (!env.APP_ACCESS_PASSWORD ||
    !env.TOKEN_ENCRYPTION_KEY || !env.HERY_KV) {
  return Response.json({
    error: "Konfigurasi belum lengkap",
    checks: {
      password: Boolean(env.APP_ACCESS_PASSWORD),
      encryption: Boolean(env.TOKEN_ENCRYPTION_KEY),
      kv: Boolean(env.HERY_KV)
    }
    }, { status: 500 });
}

      let body;
      try {
        body = await request.json();
      } catch {
        return Response.json({ error: "Permintaan tidak valid" },
          { status: 400 });
      }

      const enteredPassword =
  typeof body.password === "string" ? body.password.trim() : "";

const savedPassword =
  String(env.APP_ACCESS_PASSWORD || "").trim();

if (!enteredPassword || enteredPassword !== savedPassword) {
  return Response.json({
    success: false,
    debug: {
      inputLength: enteredPassword.length,
      secretLength: savedPassword.length
    }
  }, { status: 401 });
}
      const sid = randomHex(32);
      const signature = await sign(sid, env.TOKEN_ENCRYPTION_KEY);

      await env.HERY_KV.put("session:" + sid, "active", {
        expirationTtl: 86400
      });

      return Response.json({ success: true }, {
        headers: {
          "Set-Cookie":
            `${COOKIE}=${sid}.${signature}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=86400`
        }
      });
    }

    if (path === "/oauth/login" && method === "GET") {
      const sid = await getSession(request, env);
      if (!sid) return Response.redirect(url.origin + "/admin", 302);

      const state = randomHex(32);
      const verifier = randomHex(48);
      const challengeBytes = await crypto.subtle.digest(
        "SHA-256", enc.encode(verifier)
      );
      const challenge = b64(new Uint8Array(challengeBytes));

      await env.HERY_KV.put("oauth_state:" + state,
        JSON.stringify({ verifier, sid }),
        { expirationTtl: 600 }
      );

      const google = new URL(
        "https://accounts.google.com/o/oauth2/v2/auth"
      );
      google.searchParams.set("client_id", env.GOOGLE_CLIENT_ID);
      google.searchParams.set("redirect_uri", REDIRECT_URI);
      google.searchParams.set("response_type", "code");
      google.searchParams.set("access_type", "offline");
google.searchParams.set("prompt", "consent");
      google.searchParams.set("scope",
        "openid email profile https://www.googleapis.com/auth/youtube.readonly"
      );
      google.searchParams.set("access_type", "offline");
      google.searchParams.set("prompt", "consent");
      google.searchParams.set("state", state);
      google.searchParams.set("code_challenge", challenge);
      google.searchParams.set("code_challenge_method", "S256");

      return Response.redirect(google.toString(), 302);
    }

    if (path === "/oauth/callback" && method === "GET") {
      const sid = await getSession(request, env);
      if (!sid) return Response.redirect(url.origin + "/admin", 302);

      if (url.searchParams.get("error")) {
        return page("Google Login", `
          <h2>Login Google belum berhasil</h2>
          <p>Proses izin Google dibatalkan atau ditolak.</p>
          <a href="/youtube.html">Kembali</a>
        `);
      }

      const state = url.searchParams.get("state");
      const code = url.searchParams.get("code");

      if (!state || !code) {
        return new Response("Permintaan OAuth tidak lengkap.", {
          status: 400
        });
      }

      const saved = await env.HERY_KV.get("oauth_state:" + state);
      if (!saved) {
        return new Response("State tidak valid atau sudah kedaluwarsa.", {
          status: 400
        });
      }

      await env.HERY_KV.delete("oauth_state:" + state);
      const stateData = JSON.parse(saved);

      if (stateData.sid !== sid) {
        return new Response("Pemeriksaan keamanan gagal.", {
          status: 403
        });
      }

      const tokenResponse = await fetch(
        "https://oauth2.googleapis.com/token", {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded"
          },
          body: new URLSearchParams({
            code,
            client_id: env.GOOGLE_CLIENT_ID,
            client_secret: env.GOOGLE_CLIENT_SECRET,
            redirect_uri: REDIRECT_URI,
            grant_type: "authorization_code",
            code_verifier: stateData.verifier
          })
        }
      );

      const tokens = await tokenResponse.json();

      if (!tokenResponse.ok || !tokens.access_token) {
  return Response.json({
    error: "Google OAuth gagal",
    google_error: tokens.error || "unknown",
    details: tokens.error_description || "Tidak ada keterangan"
  }, { status: 502 });
}

      const userResponse = await fetch(
        "https://www.googleapis.com/oauth2/v3/userinfo",
        { headers: { Authorization: "Bearer " + tokens.access_token } }
      );
      const user = userResponse.ok ? await userResponse.json() : {};

      const channelResponse = await fetch(
        "https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true",
        { headers: { Authorization: "Bearer " + tokens.access_token } }
      );
      const channelData = await channelResponse.json();

if (!channelResponse.ok) {
  return Response.json({
    error: "Gagal mengambil channel YouTube",
    status: channelResponse.status,
    details: channelData
  }, { status: 502 });
}

      const channel = channelData.items?.[0];

      const record = {
        tokens,
        email: user.email || "",
        channel: channel ? {
          id: channel.id,
          title: channel.snippet?.title || "",
          views: channel.statistics?.viewCount || "0",
          videos: channel.statistics?.videoCount || "0"
        } : null,
        connectedAt: new Date().toISOString()
      };

      const encrypted = await encryptData(
        record, env.TOKEN_ENCRYPTION_KEY
      );

      await env.HERY_KV.put("youtube_connection", encrypted);

      return page("YouTube Terhubung", `
        <h2>Login Google Berhasil!</h2>
        <p>Akun: ${escapeHTML(record.email)}</p>
        <p>Channel: ${escapeHTML(record.channel?.title || "Belum ditemukan")}</p>
        <p>Token disimpan dalam bentuk terenkripsi.</p>
        <p><a href="/youtube.html">Kembali ke halaman YouTube</a></p>
      `);
      
    }
    // HERY AI TASK MANAGER STORAGE
if (
  path === "/api/tasks" &&
  (method === "GET" || method === "POST")
) {
  try {
    const sid = await getSession(request, env);

    if (!sid) {
      return Response.json(
        { error: "Login diperlukan" },
        { status: 401 }
      );
    }

    if (method === "GET") {
      const stored = await env.HERY_KV.get("hery_tasks");
      const tasks = stored ? JSON.parse(stored) : [];

      return Response.json({ success: true, tasks });
    }

    const body = await request.json();

    if (!Array.isArray(body.tasks) || body.tasks.length > 200) {
      return Response.json(
        { error: "Data tugas tidak valid" },
        { status: 400 }
      );
    }

    const tasks = body.tasks.map(task => ({
      title: String(task.title || "").slice(0, 200),
      priority: String(task.priority || "Normal").slice(0, 30),
      deadline: String(task.deadline || "").slice(0, 20),
      status: String(task.status || "Belum dikerjakan").slice(0, 50)
    }));

    await env.HERY_KV.put("hery_tasks", JSON.stringify(tasks));

    return Response.json({
      success: true,
      message: "Tugas berhasil disimpan",
      count: tasks.length
    });
  } catch (error) {
    return Response.json({
      error: "Penyimpanan tugas gagal",
      details: error.message
    }, { status: 500 });
  }
}
  // HERY AI TEAM WORKFLOW STORAGE
if (
  path === "/api/team-workflow" &&
  (method === "GET" || method === "POST")
) {
  try {
    const sid = await getSession(request, env);

    if (!sid) {
      return Response.json(
        { error: "Login diperlukan" },
        { status: 401 }
      );
    }

    if (method === "GET") {
      const stored = await env.HERY_KV.get("team_workflow");
      const items = stored ? JSON.parse(stored) : [];

      return Response.json({ success: true, items });
    }

    const body = await request.json();

    if (!Array.isArray(body.items) || body.items.length > 200) {
      return Response.json(
        { error: "Data workflow tidak valid" },
        { status: 400 }
      );
    }

    const items = body.items.map(item => ({
      title: String(item.title || "").slice(0, 200),
      notes: String(item.notes || "").slice(0, 2000),
      stage: String(item.stage || "Ide").slice(0, 50)
    }));

    await env.HERY_KV.put(
      "team_workflow",
      JSON.stringify(items)
    );

    return Response.json({
      success: true,
      message: "Workflow berhasil disimpan",
      count: items.length
    });

  } catch (error) {
    return Response.json({
      error: "Penyimpanan workflow gagal",
      details: error.message
    }, { status: 500 });
  }
}
  // HERY AI CONTENT PERFORMANCE STORAGE
if (
  path === "/api/content-performance" &&
  (method === "GET" || method === "POST")
) {
  try {
    const sid = await getSession(request, env);

    if (!sid) {
      return Response.json(
        { error: "Login diperlukan" },
        { status: 401 }
      );
    }

    if (method === "GET") {
      const stored = await env.HERY_KV.get("content_performance");
      const snapshots = stored ? JSON.parse(stored) : [];

      return Response.json({
        success: true,
        snapshots
      });
    }

    const body = await request.json();
    const snapshot = body.snapshot;

    if (
      !snapshot ||
      typeof snapshot !== "object" ||
      !Array.isArray(snapshot.videos) ||
      snapshot.videos.length > 200
    ) {
      return Response.json(
        { error: "Data performa tidak valid" },
        { status: 400 }
      );
    }

    const safeSnapshot = {
      date: String(snapshot.date || new Date().toISOString()).slice(0, 50),
      totalViews: Math.max(0, Number(snapshot.totalViews) || 0),
      videoCount: Math.max(0, Math.min(200, Number(snapshot.videoCount) || 0)),
      videos: snapshot.videos.map(video => ({
        title: String(video.title || "").slice(0, 200),
        views: Math.max(0, Number(video.views) || 0)
      }))
    };

    const stored = await env.HERY_KV.get("content_performance");
    const snapshots = stored ? JSON.parse(stored) : [];

    snapshots.unshift(safeSnapshot);

    await env.HERY_KV.put(
      "content_performance",
      JSON.stringify(snapshots.slice(0, 100))
    );

    return Response.json({
      success: true,
      message: "Catatan performa berhasil disimpan"
    });

  } catch (error) {
    return Response.json({
      error: "Penyimpanan performa gagal",
      details: error.message
    }, { status: 500 });
  }
}
    // HERY AI GOAL TRACKER STORAGE
if (
  path === "/api/goal-settings" &&
  (method === "GET" || method === "POST")
) {
  try {
    const sid = await getSession(request, env);

    if (!sid) {
      return Response.json(
        { error: "Login diperlukan" },
        { status: 401 }
      );
    }

    if (method === "GET") {
      const stored = await env.HERY_KV.get("goal_settings");
      const goals = stored ? JSON.parse(stored) : {
        videos: 100,
        views: 100000,
        subscribers: 1000
      };

      return Response.json({ success: true, goals });
    }

    const body = await request.json();

    const goals = {
      videos: Number(body.videos),
      views: Number(body.views),
      subscribers: Number(body.subscribers)
    };

    if (!Object.values(goals).every(value =>
      Number.isSafeInteger(value) && value > 0
    )) {
      return Response.json(
        { error: "Target harus berupa angka positif" },
        { status: 400 }
      );
    }

    await env.HERY_KV.put(
      "goal_settings",
      JSON.stringify(goals)
    );

    return Response.json({
      success: true,
      message: "Target berhasil disimpan"
    });

  } catch (error) {
    return Response.json({
      error: "Penyimpanan target gagal",
      details: error.message
    }, { status: 500 });
  }
}
    // HERY AI VIDEO LIBRARY STORAGE
if (
  path === "/api/video-library" &&
  (method === "GET" || method === "POST")
) {
  try {
    const sid = await getSession(request, env);

    if (!sid) {
      return Response.json(
        { error: "Login diperlukan" },
        { status: 401 }
      );
    }

    if (method === "GET") {
      const stored = await env.HERY_KV.get("video_library");
      const videos = stored ? JSON.parse(stored) : [];

      return Response.json({
        success: true,
        videos
      });
    }

    const body = await request.json();

    if (!Array.isArray(body.videos) || body.videos.length > 200) {
      return Response.json(
        { error: "Data video tidak valid" },
        { status: 400 }
      );
    }

    const videos = body.videos.map(video => ({
      title: String(video.title || "").slice(0, 200),
      category: String(video.category || "").slice(0, 100),
      status: String(video.status || "Ide").slice(0, 50),
      createdAt: String(video.createdAt || "").slice(0, 50)
    }));

    await env.HERY_KV.put(
      "video_library",
      JSON.stringify(videos)
    );

    return Response.json({
      success: true,
      message: "Video berhasil disimpan",
      count: videos.length
    });

  } catch (error) {
    return Response.json({
      error: "Penyimpanan video library gagal",
      details: error.message
    }, { status: 500 });
  }
}
    // HERY AI VIDEO SCHEDULE STORAGE
if (
  path === "/api/video-schedules" &&
  (method === "GET" || method === "POST")
) {
  try {
    const sid = await getSession(request, env);
    if (!sid) {
      return Response.json({ error: "Login diperlukan" }, { status: 401 });
    }

    if (method === "GET") {
      const stored = await env.HERY_KV.get("video_schedules");
      const schedules = stored ? JSON.parse(stored) : [];
      return Response.json({ success: true, schedules });
    }

    const body = await request.json();
    if (!Array.isArray(body.schedules) || body.schedules.length > 200) {
      return Response.json({ error: "Data jadwal tidak valid" }, { status: 400 });
    }

    const schedules = body.schedules.map(item => ({
      title: String(item.title || "").slice(0, 200),
      date: String(item.date || "").slice(0, 20),
      time: String(item.time || "").slice(0, 10),
      type: String(item.type || "").slice(0, 100),
      status: String(item.status || "Direncanakan").slice(0, 50)
    }));

    await env.HERY_KV.put("video_schedules", JSON.stringify(schedules));

    return Response.json({
      success: true,
      message: "Jadwal berhasil disimpan",
      count: schedules.length
    });
  } catch (error) {
    return Response.json({
      error: "Penyimpanan jadwal gagal",
      details: error.message
    }, { status: 500 });
  }
}
// HERY AI VIDEO PROJECT STORAGE
if (
  path === "/api/video-projects" &&
  (method === "GET" || method === "POST")
) {
  try {
    const sid = await getSession(request, env);

    if (!sid) {
      return Response.json(
        { error: "Login diperlukan" },
        { status: 401 }
      );
    }

    if (method === "GET") {
      const stored = await env.HERY_KV.get("video_projects");
      const projects = stored ? JSON.parse(stored) : [];

      return Response.json({ success: true, projects });
    }

    const body = await request.json();

    if (!Array.isArray(body.projects) || body.projects.length > 100) {
      return Response.json(
        { error: "Format proyek tidak valid" },
        { status: 400 }
      );
    }

    const projects = body.projects.map(project => ({
      title: String(project.title || "").slice(0, 200),
      type: String(project.type || "").slice(0, 100),
      status: String(project.status || "Ide").slice(0, 30),
      notes: String(project.notes || "").slice(0, 2000)
    }));

    await env.HERY_KV.put(
      "video_projects",
      JSON.stringify(projects)
    );

    return Response.json({
      success: true,
      message: "Proyek berhasil disimpan",
      count: projects.length
    });

  } catch (error) {
    return Response.json({
      error: "Penyimpanan proyek gagal",
      details: error.message
    }, { status: 500 });
  }
}
          if (path === "/api/youtube/dashboard" && method === "GET") {
      try {
      const sid = await getSession(request, env);
      if (!sid) {
        return Response.json({ error: "Login diperlukan" },
          { status: 401 });
      }

      const stored = await env.HERY_KV.get("youtube_connection");
      if (!stored) {
        return Response.json({ error: "YouTube belum terhubung" },
          { status: 404 });
      }

      let record;
      try {
        record = await decryptData(
          stored, env.TOKEN_ENCRYPTION_KEY
        );
      } catch {
        return Response.json({ error: "Data koneksi tidak dapat dibaca" },
          { status: 500 });
      }

      let accessToken = record.tokens.access_token;

      const apiRequest = async (url) => fetch(url, {
        headers: { Authorization: "Bearer " + accessToken }
      });

      let channelResponse = await apiRequest(
        "https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&mine=true"
      );

      // Perbarui access token jika sudah kedaluwarsa.
      if (channelResponse.status === 401 &&
          record.tokens.refresh_token) {
        const refreshResponse = await fetch(
          "https://oauth2.googleapis.com/token", {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded"
            },
            body: new URLSearchParams({
              client_id: env.GOOGLE_CLIENT_ID,
              client_secret: env.GOOGLE_CLIENT_SECRET,
              refresh_token: record.tokens.refresh_token,
              grant_type: "refresh_token"
            })
          }
        );

        const refreshed = await refreshResponse.json();

        if (!refreshResponse.ok || !refreshed.access_token) {
          return Response.json({
            error: "Gagal memperbarui akses Google",
            details: refreshed.error || "Refresh gagal"
          }, { status: 502 });
        }

        record.tokens = {
          ...record.tokens,
          ...refreshed,
          refresh_token: record.tokens.refresh_token
        };

        accessToken = record.tokens.access_token;

        const encrypted = await encryptData(
          record, env.TOKEN_ENCRYPTION_KEY
        );
        await env.HERY_KV.put("youtube_connection", encrypted);

        channelResponse = await apiRequest(
          "https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&mine=true"
        );
      }

      const channelData = await channelResponse.json();

      if (!channelResponse.ok) {
        return Response.json({
          error: "Gagal mengambil statistik channel",
          details: channelData.error?.message || "API error"
        }, { status: 502 });
      }

      const channel = channelData.items?.[0];

      if (!channel) {
        return Response.json({
          error: "Channel YouTube tidak ditemukan"
        }, { status: 404 });
      }

      const playlistId =
        channel.contentDetails?.relatedPlaylists?.uploads;

      let videos = [];

      if (playlistId) {
        const playlistResponse = await apiRequest(
          "https://www.googleapis.com/youtube/v3/playlistItems?" +
          new URLSearchParams({
            part: "snippet,contentDetails",
            playlistId,
            maxResults: "10"
          })
        );

        const playlistData = await playlistResponse.json();

        if (!playlistResponse.ok) {
          return Response.json({
            error: "Gagal mengambil daftar video",
            details: playlistData.error?.message || "API error"
          }, { status: 502 });
        }

        const ids = (playlistData.items || [])
          .map(item => item.contentDetails?.videoId)
          .filter(Boolean);

        if (ids.length) {
          const videoResponse = await apiRequest(
            "https://www.googleapis.com/youtube/v3/videos?" +
            new URLSearchParams({
              part: "snippet,statistics",
              id: ids.join(",")
            })
          );

          const videoData = await videoResponse.json();

          if (!videoResponse.ok) {
            return Response.json({
              error: "Gagal mengambil statistik video",
              details: videoData.error?.message || "API error"
            }, { status: 502 });
          }

          videos = (videoData.items || []).map(video => ({
            id: video.id,
            title: video.snippet?.title || "",
            publishedAt: video.snippet?.publishedAt || "",
            views: video.statistics?.viewCount || "0",
            likes: video.statistics?.likeCount || "0",
            comments: video.statistics?.commentCount || "0"
          }));
        }
      }

      return Response.json({
        success: true,
        channel: {
          id: channel.id,
          title: channel.snippet?.title || "",
          subscribers: channel.statistics?.subscriberCount || "0",
          views: channel.statistics?.viewCount || "0",
          videos: channel.statistics?.videoCount || "0"
        },
                videos
      });
    } catch (error) {
      return Response.json({
        error: "Dashboard mengalami kesalahan",
        details: error.message
      }, { status: 500 });
    }
  }

    if (path === "/api/youtube/status" && method === "GET") {
      const sid = await getSession(request, env);
      if (!sid) return Response.json({ error: "Login diperlukan" },
        { status: 401 });

      const stored = await env.HERY_KV.get("youtube_connection");
      if (!stored) return Response.json({ connected: false });

      try {
        const record = await decryptData(
          stored, env.TOKEN_ENCRYPTION_KEY
        );
        return Response.json({
          connected: true,
          email: record.email,
          channel: record.channel,
          connectedAt: record.connectedAt
        });
      } catch {
        return Response.json({ error: "Data koneksi tidak dapat dibaca" },
          { status: 500 });
      }
    }

    if (path === "/api/youtube/disconnect" && method === "POST") {
      const sid = await getSession(request, env);
      if (!sid) return Response.json({ error: "Login diperlukan" },
        { status: 401 });

      await env.HERY_KV.delete("youtube_connection");
      return Response.json({ success: true });
    }


    // HERY AI VIDEO STUDIO: secure health check for owner-managed ComfyUI server
    if (path === "/api/video-engine/status" && method === "GET") {
      const sid = await getSession(request, env);
      if (!sid) return Response.json({ error: "Login diperlukan" }, { status: 401 });

      const configuredUrl = String(env.VIDEO_ENGINE_URL || "").trim();
      if (!configuredUrl) {
        return Response.json({
          success: true,
          connected: false,
          configured: false,
          engine: "ComfyUI",
          message: "Server video AI belum dikonfigurasi. Tambahkan VIDEO_ENGINE_URL sebagai Worker variable setelah menyiapkan server GPU milik sendiri."
        });
      }

      let engineUrl;
      try {
        engineUrl = new URL(configuredUrl);
        if (engineUrl.protocol !== "https:" || engineUrl.username || engineUrl.password) {
          throw new Error("URL harus HTTPS dan tidak boleh menyimpan username/password.");
        }
        engineUrl.pathname = (engineUrl.pathname.endsWith("/") ? engineUrl.pathname.slice(0, -1) : engineUrl.pathname) + "/system_stats";
        engineUrl.search = "";
        engineUrl.hash = "";
      } catch (error) {
        return Response.json({
          success: false, connected: false, configured: true,
          message: "VIDEO_ENGINE_URL tidak valid: " + String(error.message || error).slice(0, 180)
        }, { status: 400 });
      }

      try {
        const headers = {};
        if (env.VIDEO_ENGINE_TOKEN) {
          headers.Authorization = "Bearer " + env.VIDEO_ENGINE_TOKEN;
        }
        const response = await fetch(engineUrl.toString(), {
          method: "GET",
          headers,
          signal: AbortSignal.timeout(8000)
        });
        if (!response.ok) {
          return Response.json({
            success: true, connected: false, configured: true,
            engine: "ComfyUI",
            message: "Server merespons HTTP " + response.status + ". Periksa alamat dan autentikasi server."
          });
        }
        const stats = await response.json();
        return Response.json({
          success: true, connected: true, configured: true,
          engine: "ComfyUI",
          message: "Server ComfyUI merespons. Model dan workflow tetap perlu diperiksa di server.",
          system: {
            devices: Array.isArray(stats.devices) ? stats.devices.length : 0,
            hasSystemStats: true
          }
        });
      } catch (error) {
        return Response.json({
          success: true, connected: false, configured: true,
          engine: "ComfyUI",
          message: "Server belum dapat dijangkau. Periksa koneksi HTTPS/tunnel, server GPU, dan token akses."
        });
      }
    }

    // HERY AI AUTO PILOT: approval queue, logs, and manual analysis
    if (path.startsWith("/api/auto-pilot/")) {
      const sid = await getSession(request, env);
      if (!sid) return Response.json({ error: "Login diperlukan" }, { status: 401 });

      if (path === "/api/auto-pilot/status" && method === "GET") {
        const approvals = JSON.parse(await env.HERY_KV.get("hery_auto_pilot_approvals") || "[]");
        const logs = JSON.parse(await env.HERY_KV.get("hery_auto_pilot_logs") || "[]");
        return Response.json({
          success: true,
          schedule: "Setiap jam 07.00-20.00 WIB",
          pending: approvals.filter(x => x.status === "pending").length,
          approved: approvals.filter(x => x.status === "approved").length,
          rejected: approvals.filter(x => x.status === "rejected").length,
          lastLog: logs[0] || null
        });
      }

      if (path === "/api/auto-pilot/approvals" && method === "GET") {
        const approvals = JSON.parse(await env.HERY_KV.get("hery_auto_pilot_approvals") || "[]");
        return Response.json({ success: true, approvals });
      }

      if (path === "/api/auto-pilot/logs" && method === "GET") {
        const logs = JSON.parse(await env.HERY_KV.get("hery_auto_pilot_logs") || "[]");
        return Response.json({ success: true, logs });
      }

      if (path === "/api/auto-pilot/run" && method === "POST") {
        try {
          const result = await runHeryAutoPilot(env, new Date());
          return Response.json(result);
        } catch (error) {
          await heryAutoPilotLog(env, "error", "Analisis manual gagal.", { error: error.message });
          return Response.json({ error: error.message }, { status: 502 });
        }
      }

      if (path === "/api/auto-pilot/content-draft" && method === "POST") {
        try {
          const body = await request.json();
          const id = String(body.id || "");
          const approvals = JSON.parse(await env.HERY_KV.get("hery_auto_pilot_approvals") || "[]");
          const item = approvals.find(x => x.id === id);
          if (!item) return Response.json({ error: "Analisis tidak ditemukan." }, { status: 404 });
          if (item.status !== "approved") {
            return Response.json({ error: "Setujui rekomendasi terlebih dahulu sebelum membuat draf." }, { status: 409 });
          }

          const drafts = JSON.parse(await env.HERY_KV.get("hery_auto_pilot_content_drafts") || "[]");
          const existingDraft = drafts.find(d => d.sourceAnalysisId === id);
          if (existingDraft) {
            return Response.json({ success: true, draft: existingDraft, alreadyExists: true });
          }

          const sourceTitle = String(item.topVideo?.title || "Konten baru untuk channel").slice(0, 300);
          const channelName = String(item.channel || "Hery Musical").slice(0, 100);
          const metrics = item.metrics || {};
          const safeFallbackTitle = sourceTitle.replace(/[<>]/g, "").slice(0, 82);
          let generated = null;
          let generationMode = "template";
          let aiFailureReason = null;

          // Cloudflare Workers AI is optional until the AI binding is enabled.
          if (env.AI && typeof env.AI.run === "function") {
            try {
              const aiResult = await env.AI.run("@cf/google/gemma-4-26b-a4b-it", {
                messages: [
                  {
                    role: "system",
                    content: "Kamu adalah editor strategi YouTube untuk channel musik. Buat paket konten orisinal dalam bahasa Indonesia. Jangan menyalin judul, lirik, melodi, merek, atau karya orang lain. Jangan membuat klaim performa atau fakta yang tidak diberikan. Balas hanya JSON valid tanpa markdown dengan properti: title (string maksimal 90 karakter), description (string), hashtags (array string 3-8 item dengan #), tags (array string 5-15 item), videoIdea (string), videoPrompt (string berbahasa Inggris yang orisinal), thumbnailPrompt (string berbahasa Inggris untuk thumbnail 16:9)."
                  },
                  {
                    role: "user",
                    content: JSON.stringify({
                      channel: channelName,
                      topVideoAsPerformanceReferenceOnly: sourceTitle,
                      metrics: {
                        subscribers: metrics.subscribers || 0,
                        analyzedVideos: metrics.analyzedVideos || 0,
                        averageViews: metrics.averageViews || 0
                      },
                      strategy: Array.isArray(item.strategy) ? item.strategy.slice(0, 8) : [],
                      requirements: "Buat ide baru yang cocok untuk channel musik. Referensi hanya untuk memahami minat penonton secara umum, bukan untuk meniru konten sumber. Hindari lirik lagu yang sudah ada dan visual berhak cipta."
                    })
                  }
                ],
                max_tokens: 1200,
                temperature: 0.35,
                response_format: { type: "json_object" },
                chat_template_kwargs: { enable_thinking: false }
              });
              const aiContent = aiResult?.response ?? aiResult?.choices?.[0]?.message?.content ?? aiResult?.result?.response ?? "";
              let raw = typeof aiContent === "string"
                ? aiContent.trim()
                : Array.isArray(aiContent)
                  ? aiContent.map(part => typeof part === "string" ? part : String(part?.text || "")).join("").trim()
                  : "";
              if (!raw) aiFailureReason = "Respons AI kosong atau format respons tidak dikenali.";
              raw = raw.replace(/^\u0060{3}(?:json)?\s*/i, "").replace(/\s*\u0060{3}$/i, "");
              const first = raw.indexOf("{");
              const last = raw.lastIndexOf("}");
              if (first >= 0 && last > first) {
                const parsed = JSON.parse(raw.slice(first, last + 1));
                if (typeof parsed.title === "string" &&
                    typeof parsed.description === "string" &&
                    typeof parsed.videoIdea === "string" &&
                    typeof parsed.videoPrompt === "string" &&
                    typeof parsed.thumbnailPrompt === "string") {
                  generated = {
                    title: parsed.title.slice(0, 100).replace(/[<>]/g, ""),
                    description: parsed.description.slice(0, 5000),
                    hashtags: Array.isArray(parsed.hashtags) ? parsed.hashtags.slice(0, 8).map(x => String(x).slice(0, 80)) : [],
                    tags: Array.isArray(parsed.tags) ? parsed.tags.slice(0, 15).map(x => String(x).slice(0, 100)) : [],
                    videoIdea: parsed.videoIdea.slice(0, 2000),
                    videoPrompt: parsed.videoPrompt.slice(0, 2000),
                    thumbnailPrompt: parsed.thumbnailPrompt.slice(0, 2000)
                  };
                  if (!generated.hashtags.length) generated.hashtags = ["#HeryMusical", "#MusikViral", "#MusikIndonesia"];
                  if (!generated.tags.length) generated.tags = ["Hery Musical", "musik", "musik Indonesia", "DJ remix", "video musik"];
                  generationMode = "cloudflare-workers-ai";
                }
              }
              if (!generated && !aiFailureReason) {
                aiFailureReason = raw
                  ? "Respons AI diterima tetapi tidak berisi JSON paket konten yang valid."
                  : "Workers AI tidak mengembalikan teks.";
              }
            } catch (aiError) {
              aiFailureReason = String(aiError.message || aiError).slice(0, 300);
            }
          }
          if (!generated && env.AI && typeof env.AI.run === "function") {
            await heryAutoPilotLog(env, "warning", "AI generatif gagal; sistem memakai template cadangan.", {
              model: "@cf/google/gemma-4-26b-a4b-it",
              reason: aiFailureReason || "Respons AI tidak dapat diproses."
            });
          }

          const fallback = {
            title: safeFallbackTitle,
            description: safeFallbackTitle + "\n\nIkuti channel untuk konten musik dan hiburan terbaru.\n\n#HeryMusical #MusikViral #MusikIndonesia",
            hashtags: ["#HeryMusical", "#MusikViral", "#MusikIndonesia", "#MusikTerbaru"],
            tags: ["Hery Musical", "musik viral", "musik terbaru", "DJ remix", "musik Indonesia"],
            videoIdea: "Buat konsep baru yang mengambil pelajaran dari performa video: " + sourceTitle + ". Gunakan aransemen, visual, dan narasi orisinal; jangan menyalin karya lain.",
            videoPrompt: "Create an original, engaging music video concept for the channel " + channelName + ". Theme inspired by the broad audience appeal of: " + sourceTitle + ". Use original visuals, clear subject, dynamic but tasteful camera movement, polished lighting, and a coherent beginning, middle, and ending. Do not reproduce existing copyrighted footage, characters, or music.",
            thumbnailPrompt: "Create a high-contrast 16:9 YouTube thumbnail for an original music video. Main theme: " + safeFallbackTitle + ". One clear focal subject, expressive composition, vivid lighting, readable visual hierarchy, no logos or misleading claims. Leave clean space for a short title."
          };
          const content = generated || fallback;
          const draft = {
            id: "draft-" + Date.now() + "-" + randomHex(4),
            createdAt: new Date().toISOString(),
            sourceAnalysisId: id,
            status: "draft",
            channel: channelName,
            ...content,
            generationMode,
            suggestedPublishTime: "18.00 WIB (saran awal; sesuaikan dengan analitik audiens)",
            sourceMetrics: metrics,
            disclaimer: generationMode === "cloudflare-workers-ai"
              ? "Draf dibantu AI generatif. Tetap periksa fakta, hak cipta, dan kualitas sebelum digunakan."
              : "Draf cadangan berbasis template; periksa fakta, hak cipta, dan kualitas sebelum digunakan."
          };
          drafts.unshift(draft);
          await env.HERY_KV.put("hery_auto_pilot_content_drafts", JSON.stringify(drafts.slice(0, 100)));
          await heryAutoPilotLog(env, "success", "Paket draf konten berhasil dibuat.", { draftId: draft.id, sourceAnalysisId: id, generationMode });
          return Response.json({ success: true, draft });
        } catch (error) {
          return Response.json({ error: error.message || "Gagal membuat draf konten." }, { status: 500 });
        }
      }

      if (path === "/api/auto-pilot/content-draft/update" && method === "POST") {
        try {
          const body = await request.json();
          const id = String(body.id || "");
          const allowed = ["title", "description", "videoIdea", "videoPrompt", "thumbnailPrompt", "suggestedPublishTime"];
          const drafts = JSON.parse(await env.HERY_KV.get("hery_auto_pilot_content_drafts") || "[]");
          const index = drafts.findIndex(x => x.id === id);
          if (index < 0) return Response.json({ error: "Draf tidak ditemukan." }, { status: 404 });
          for (const key of allowed) {
            if (typeof body[key] === "string") drafts[index][key] = body[key].slice(0, key === "description" ? 5000 : 2000);
          }
          if (Array.isArray(body.hashtags)) drafts[index].hashtags = body.hashtags.slice(0, 20).map(x => String(x).slice(0, 80));
          if (Array.isArray(body.tags)) drafts[index].tags = body.tags.slice(0, 30).map(x => String(x).slice(0, 100));
          drafts[index].updatedAt = new Date().toISOString();
          await env.HERY_KV.put("hery_auto_pilot_content_drafts", JSON.stringify(drafts.slice(0, 100)));
          await heryAutoPilotLog(env, "success", "Draf konten diperbarui.", { draftId: id });
          return Response.json({ success: true, draft: drafts[index] });
        } catch (error) {
          return Response.json({ error: error.message || "Gagal menyimpan draf." }, { status: 500 });
        }
      }

      if (path === "/api/auto-pilot/content-drafts" && method === "GET") {
        const drafts = JSON.parse(await env.HERY_KV.get("hery_auto_pilot_content_drafts") || "[]");
        return Response.json({ success: true, drafts });
      }

      if (path === "/api/auto-pilot/approval" && method === "POST") {
        const body = await request.json();
        const id = String(body.id || "");
        const decision = String(body.decision || "");
        if (!id || !["approved", "rejected"].includes(decision)) {
          return Response.json({ error: "ID atau keputusan tidak valid." }, { status: 400 });
        }
        const approvals = JSON.parse(await env.HERY_KV.get("hery_auto_pilot_approvals") || "[]");
        const item = approvals.find(x => x.id === id);
        if (!item) return Response.json({ error: "Rekomendasi tidak ditemukan." }, { status: 404 });
        if (item.status !== "pending") {
          return Response.json({ error: "Rekomendasi sudah diputuskan." }, { status: 409 });
        }
        item.status = decision;
        item.decidedAt = new Date().toISOString();
        await env.HERY_KV.put("hery_auto_pilot_approvals", JSON.stringify(approvals));
        await heryAutoPilotLog(env, "info", "Rekomendasi " + decision + " oleh pengelola.", { analysisId: id });
        return Response.json({ success: true, approval: item });
      }
      return Response.json({ error: "Endpoint Auto Pilot tidak ditemukan." }, { status: 404 });
    }

    return env.ASSETS.fetch(request);
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil((async () => {
      try {
        await runHeryAutoPilot(env, new Date(controller.scheduledTime));
      } catch (error) {
        await heryAutoPilotLog(env, "error", "Jadwal analisis otomatis gagal.", {
          error: error.message
        });
      }
    })());
  }
};