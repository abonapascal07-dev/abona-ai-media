const express = require("express");
const cors = require("cors");
const { createClient } = require("@supabase/supabase-js");
const { ImapFlow } = require("imapflow");
const nodemailer = require("nodemailer");

const app = express();
app.use(cors({ origin: "*" }));
app.use(express.json({ limit: "10mb" }));

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const SUPABASE_AUTH_KEY =
  process.env.SUPABASE_ANON_KEY ||
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY;

const YOUTUBE_REDIRECT_URI = "https://abona-ai-media.onrender.com/auth/youtube/callback";
const FRONTEND_URL = "https://abona-ai-media.vercel.app";

app.get("/", (req, res) => {
  res.json({ status: "ABONA AI Video & Email Engine Online", mcp: "/mcp" });
});

// ================= AUTH PROXY (BYPASS MOBILE DNS BLOCKS) =================
app.post("/api/auth/login", async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: "Email and password are required." });
  }
  try {
    const r = await fetch(`${process.env.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": SUPABASE_AUTH_KEY
      },
      body: JSON.stringify({ email, password })
    });
    const data = await r.json();
    if (!r.ok) {
      return res.status(r.status).json({ error: data.error_description || data.msg || data.error || "Sign in failed." });
    }
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/auth/signup", async (req, res) => {
  const { email, password, emailRedirectTo } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: "Email and password are required." });
  }
  try {
    const r = await fetch(`${process.env.SUPABASE_URL}/auth/v1/signup`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": SUPABASE_AUTH_KEY
      },
      body: JSON.stringify({ email, password, email_redirect_to: emailRedirectTo })
    });
    const data = await r.json();
    if (!r.ok) {
      return res.status(r.status).json({ error: data.msg || data.error_description || data.error || "Sign up failed." });
    }
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= CONVERSATIONAL CHAT (/api/chat) =================
app.post("/api/chat", async (req, res) => {
  const { message, history = [], language = "en" } = req.body || {};
  if (!message) {
    return res.status(400).json({ error: "Missing message" });
  }

  try {
    const formattedHistory = Array.isArray(history)
      ? history.slice(-8).map((m) => ({
          role: m.role === "assistant" ? "model" : "user",
          parts: [{ text: String(m.content || "") }]
        }))
      : [];

    const systemInstruction =
      language === "fr"
        ? "Tu es ABONA AI, un assistant IA direct, clair et utile pour créateurs et boutiques e-commerce. Réponds en français naturel. Discute d'abord des idées, hooks, emails ou questions sans lancer de rendu vidéo sauf si l'utilisateur demande explicitement de générer/créer une vidéo."
        : "You are ABONA AI, a clear and helpful AI assistant for creators and e-commerce stores. Reply in natural English. Chat first about ideas, hooks, emails, or questions without launching video renders unless the user explicitly asks to generate/create a video.";

    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents: [
            ...formattedHistory,
            { role: "user", parts: [{ text: String(message) }] }
          ]
        })
      }
    );

    const data = await geminiRes.json();
    const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!reply) {
      return res.status(502).json({ error: "Empty response from Gemini" });
    }

    res.json({ ok: true, reply });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= AVATAR STUDIO (FAL.AI) =================
app.post("/api/avatar/customize", async (req, res) => {
  const { name, gender, base_front_url, base_back_url, modification_prompt } = req.body || {};
  if (!modification_prompt) {
    return res.status(400).json({ error: "Missing modification_prompt" });
  }

  try {
    const frontPrompt = `Studio portrait avatar (${gender || "female"}, ${name || "Avatar"}), front view, clean neutral studio backdrop, sharp realistic details, ${modification_prompt}`;
    const backPrompt = `Studio portrait avatar (${gender || "female"}, ${name || "Avatar"}), back view facing away from camera, clean neutral studio backdrop, matching styling and proportions, ${modification_prompt}`;

    const [frontRes, backRes] = await Promise.all([
      fetch("https://fal.run/fal-ai/flux/schnell", {
        method: "POST",
        headers: {
          "Authorization": `Key ${process.env.FAL_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          prompt: frontPrompt.slice(0, 900),
          image_url: base_front_url,
          image_size: "portrait_4_3",
          num_images: 1
        })
      }),
      fetch("https://fal.run/fal-ai/flux/schnell", {
        method: "POST",
        headers: {
          "Authorization": `Key ${process.env.FAL_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          prompt: backPrompt.slice(0, 900),
          image_url: base_back_url,
          image_size: "portrait_4_3",
          num_images: 1
        })
      })
    ]);

    const frontData = await frontRes.json();
    const backData = await backRes.json();

    const frontUrl = frontData?.images?.[0]?.url || base_front_url;
    const backUrl = backData?.images?.[0]?.url || base_back_url;

    res.json({
      ok: true,
      front_image_url: frontUrl,
      back_image_url: backUrl
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/avatar/generate-video", async (req, res) => {
  const { user_id, avatar_name, front_image_url, action_description, target_platform } = req.body || {};
  if (!action_description) {
    return res.status(400).json({ error: "Missing action_description" });
  }

  try {
    const title = `${avatar_name || "Avatar"} — ${action_description.split(/\s+/).slice(0, 4).join(" ")}`;

    const { data: brief, error: insertErr } = await supabase
      .from("ad_requests")
      .insert({
        user_id: user_id || null,
        product_name: title.slice(0, 120),
        product_description: action_description,
        creative_direction: `Avatar (${avatar_name || "Custom"})`,
        target_platform: target_platform || "TikTok + YouTube Shorts (Both)",
        status: "Queued avatar video..."
      })
      .select()
      .single();

    if (insertErr) throw insertErr;

    const falEndpoint = front_image_url
      ? "https://queue.fal.run/fal-ai/kling-video/v1.6/standard/image-to-video"
      : "https://queue.fal.run/fal-ai/kling-video/v1.6/standard/text-to-video";

    const payload = front_image_url
      ? {
          prompt: action_description.slice(0, 900),
          image_url: front_image_url,
          duration: "10"
        }
      : {
          prompt: action_description.slice(0, 900),
          aspect_ratio: "9:16",
          duration: "10"
        };

    const falRes = await fetch(falEndpoint, {
      method: "POST",
      headers: {
        "Authorization": `Key ${process.env.FAL_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });

    const falData = await falRes.json();
    if (!falData.request_id) {
      throw new Error(falData.detail || "Fal.ai did not return a request_id");
    }

    await supabase
      .from("ad_requests")
      .update({ status: `Rendering:${falData.request_id}` })
      .eq("id", brief.id);

    res.json({
      ok: true,
      brief_id: brief.id,
      request_id: falData.request_id
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= YOUTUBE OAUTH & PUBLISHING =================
app.get("/auth/youtube", (req, res) => {
  const { user_id } = req.query;
  if (!user_id) {
    return res.status(400).send("Missing user_id");
  }

  const params = new URLSearchParams({
    client_id: process.env.YOUTUBE_CLIENT_ID,
    redirect_uri: YOUTUBE_REDIRECT_URI,
    response_type: "code",
    scope: [
      "https://www.googleapis.com/auth/youtube.upload",
      "https://www.googleapis.com/auth/youtube.readonly"
    ].join(" "),
    access_type: "offline",
    prompt: "consent",
    state: user_id
  });

  res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
});

app.get("/auth/youtube/callback", async (req, res) => {
  const { code, state: user_id, error } = req.query;

  if (error || !code || !user_id) {
    return res.redirect(`${FRONTEND_URL}/?youtube=error`);
  }

  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: process.env.YOUTUBE_CLIENT_ID,
        client_secret: process.env.YOUTUBE_CLIENT_SECRET,
        redirect_uri: YOUTUBE_REDIRECT_URI,
        grant_type: "authorization_code"
      })
    });

    const tokens = await tokenRes.json();
    if (!tokens.access_token) {
      console.error("YouTube token error:", tokens);
      return res.redirect(`${FRONTEND_URL}/?youtube=token_error`);
    }

    let channelName = "YouTube Channel";
    try {
      const chRes = await fetch(
        "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
        { headers: { Authorization: `Bearer ${tokens.access_token}` } }
      );
      const chData = await chRes.json();
      if (chData?.items?.[0]?.snippet?.title) {
        channelName = chData.items[0].snippet.title;
      }
    } catch (_) {}

    const expiresAt = tokens.expires_in
      ? new Date(Date.now() + tokens.expires_in * 1000).toISOString()
      : null;

    await supabase.from("social_accounts").upsert(
      {
        user_id,
        platform: "youtube",
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token || null,
        expires_at: expiresAt,
        channel_name: channelName
      },
      { onConflict: "user_id,platform" }
    );

    res.redirect(`${FRONTEND_URL}/?youtube=connected`);
  } catch (err) {
    console.error("YouTube callback error:", err);
    res.redirect(`${FRONTEND_URL}/?youtube=error`);
  }
});

async function publishToYouTubeShort(userId, videoUrl, title, description) {
  const { data: account } = await supabase
    .from("social_accounts")
    .select("*")
    .eq("user_id", userId)
    .eq("platform", "youtube")
    .single();

  if (!account) {
    throw new Error("No connected YouTube account found for this user");
  }

  let accessToken = account.access_token;

  if (account.refresh_token) {
    const refreshRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.YOUTUBE_CLIENT_ID,
        client_secret: process.env.YOUTUBE_CLIENT_SECRET,
        refresh_token: account.refresh_token,
        grant_type: "refresh_token"
      })
    });
    const refreshData = await refreshRes.json();
    if (refreshData.access_token) {
      accessToken = refreshData.access_token;
      await supabase
        .from("social_accounts")
        .update({ access_token: accessToken })
        .eq("id", account.id);
    }
  }

  const videoRes = await fetch(videoUrl);
  const videoBuffer = Buffer.from(await videoRes.arrayBuffer());

  const metadata = {
    snippet: {
      title: `${title} #Shorts`.slice(0, 95),
      description: `${description}\n\n#Shorts`,
      categoryId: "22"
    },
    status: {
      privacyStatus: "public",
      selfDeclaredMadeForKids: false
    }
  };

  const initRes = await fetch(
    "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Length": videoBuffer.length.toString(),
        "X-Upload-Content-Type": "video/mp4"
      },
      body: JSON.stringify(metadata)
    }
  );

  const uploadUrl = initRes.headers.get("location");
  if (!uploadUrl) {
    const errText = await initRes.text();
    throw new Error("YouTube init upload failed: " + errText.slice(0, 120));
  }

  const uploadRes = await fetch(uploadUrl, {
    method: "PUT",
    headers: {
      "Content-Type": "video/mp4",
      "Content-Length": videoBuffer.length.toString()
    },
    body: videoBuffer
  });

  const uploaded = await uploadRes.json();
  return { published: true, youtube_id: uploaded.id };
}

// ================= CORE VIDEO HELPERS =================
async function startVideoRender({ brief_id, product_name, product_description, creative_direction, target_platform }) {
  if (brief_id) {
    await supabase
      .from("ad_requests")
      .update({ status: "Generating AI Script..." })
      .eq("id", brief_id);
  }

  const geminiRes = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{
          parts: [{
            text: `Write a punchy, high-converting vertical commercial visual prompt (9:16) for ${target_platform || "TikTok + YouTube Shorts"}. Style: ${creative_direction || "UGC Testimonial"}. Product: ${product_name}. Details: ${product_description || product_name}. Describe realistic lighting, camera motion, and product showcase in under 800 characters. Output ONLY the visual prompt.`
          }]
        }]
      })
    }
  );

  const geminiData = await geminiRes.json();
  const videoPrompt =
    geminiData?.candidates?.[0]?.content?.parts?.[0]?.text ||
    `${creative_direction || "UGC"} commercial video for ${product_name}: ${product_description || ""}`;

  const falRes = await fetch("https://queue.fal.run/fal-ai/kling-video/v1.6/standard/text-to-video", {
    method: "POST",
    headers: {
      "Authorization": `Key ${process.env.FAL_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      prompt: videoPrompt.slice(0, 950),
      aspect_ratio: "9:16",
      duration: "10"
    })
  });

  const falData = await falRes.json();
  if (!falData.request_id) {
    throw new Error(falData.detail || "Fal.ai did not return a request_id");
  }

  if (brief_id) {
    await supabase
      .from("ad_requests")
      .update({ status: `Rendering:${falData.request_id}` })
      .eq("id", brief_id);
  }

  return { request_id: falData.request_id, prompt: videoPrompt };
}

// ================= AI VIDEO GENERATION & PUBLISHING =================
app.post("/api/generate-video", async (req, res) => {
  const { brief_id, product_name, product_description, creative_direction, target_platform } = req.body;

  if (!brief_id || !product_name) {
    return res.status(400).json({ error: "Missing brief_id or product_name" });
  }

  try {
    const result = await startVideoRender({
      brief_id,
      product_name,
      product_description,
      creative_direction,
      target_platform
    });
    res.json({ ok: true, request_id: result.request_id });
  } catch (err) {
    console.error("Generation error:", err);
    await supabase
      .from("ad_requests")
      .update({ status: "Error: " + err.message.slice(0, 60) })
      .eq("id", brief_id);
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/check-video/:brief_id", async (req, res) => {
  const { brief_id } = req.params;

  try {
    const { data: brief, error } = await supabase
      .from("ad_requests")
      .select("*")
      .eq("id", brief_id)
      .single();

    if (error || !brief) {
      return res.status(404).json({ error: "Brief not found" });
    }

    if (brief.video_url && !brief.status?.startsWith("Rendering:")) {
      return res.json({ status: brief.status, video_url: brief.video_url });
    }

    if (!brief.status || !brief.status.startsWith("Rendering:")) {
      return res.json({ status: brief.status });
    }

    const requestId = brief.status.split(":")[1];
    const resultRes = await fetch(
      `https://queue.fal.run/fal-ai/kling-video/v1.6/standard/requests/${requestId}`,
      {
        headers: { "Authorization": `Key ${process.env.FAL_KEY}` }
      }
    );

    const resultData = await resultRes.json();
    const videoUrl = resultData?.video?.url || resultData?.data?.video?.url;

    if (videoUrl) {
      const nextStatus = "Ready for Review";
      await supabase
        .from("ad_requests")
        .update({
          status: nextStatus,
          video_url: videoUrl
        })
        .eq("id", brief_id);

      return res.json({ status: nextStatus, video_url: videoUrl });
    }

    res.json({ status: "Still rendering..." });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/publish-video", async (req, res) => {
  const { brief_id } = req.body;
  if (!brief_id) {
    return res.status(400).json({ error: "Missing brief_id" });
  }

  try {
    const { data: brief, error } = await supabase
      .from("ad_requests")
      .select("*")
      .eq("id", brief_id)
      .single();

    if (error || !brief || !brief.video_url) {
      return res.status(404).json({ error: "Video not ready yet" });
    }

    await supabase
      .from("ad_requests")
      .update({ status: "Publishing..." })
      .eq("id", brief_id);

    const results = [];
    if (brief.user_id) {
      const ytResult = await publishToYouTubeShort(
        brief.user_id,
        brief.video_url,
        brief.product_name || "AI Short",
        brief.product_description || ""
      );
      results.push(ytResult);
    }

    await supabase
      .from("ad_requests")
      .update({ status: "Completed & Published on YouTube" })
      .eq("id", brief_id);

    res.json({ ok: true, status: "Completed & Published on YouTube", results });
  } catch (err) {
    console.error("Publish error:", err);
    await supabase
      .from("ad_requests")
      .update({ status: "Ready for Review" })
      .eq("id", brief_id);
    res.status(500).json({ error: err.message });
  }
});

// ================= MCP SERVER (CLAUDE, GEMINI, CHATGPT) =================
const MCP_TOOLS = [
  {
    name: "preview_script",
    description: "Generate a high-converting 60-second vertical (9:16) TikTok/YouTube Shorts ad script for a product.",
    inputSchema: {
      type: "object",
      properties: {
        product_name: { type: "string", description: "Name of the product or service" },
        benefit: { type: "string", description: "Main customer benefit or angle" }
      },
      required: ["product_name"]
    }
  },
  {
    name: "generate_video_ad",
    description: "Launch a 9:16 vertical AI video ad render on ABONA AI Studio and return the brief_id and request_id.",
    inputSchema: {
      type: "object",
      properties: {
        product_name: { type: "string", description: "Product title" },
        product_description: { type: "string", description: "Visual description and ad hook" },
        creative_direction: { type: "string", description: "Style such as UGC Testimonial or Luxury Showcase" },
        target_platform: { type: "string", description: "TikTok + YouTube Shorts (Both)" }
      },
      required: ["product_name", "product_description"]
    }
  },
  {
    name: "check_video_status",
    description: "Check the rendering status and retrieve the video URL of a generated ABONA AI video by brief_id or request_id.",
    inputSchema: {
      type: "object",
      properties: {
        brief_id: { type: "string", description: "Supabase ad_requests UUID" },
        request_id: { type: "string", description: "Fal.ai request_id if no brief_id was used" }
      }
    }
  }
];

app.get("/mcp", (req, res) => {
  res.json({
    name: "abona-ai-mcp",
    version: "1.0.0",
    protocol: "MCP JSON-RPC 2.0 (HTTP POST /mcp)",
    tools: MCP_TOOLS.map(t => t.name)
  });
});

app.post("/mcp", async (req, res) => {
  const { jsonrpc = "2.0", id = null, method, params = {} } = req.body || {};

  try {
    if (method === "initialize") {
      return res.json({
        jsonrpc,
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "abona-ai-mcp", version: "1.0.0" }
        }
      });
    }

    if (method === "notifications/initialized") {
      return res.status(204).end();
    }

    if (method === "tools/list") {
      return res.json({
        jsonrpc,
        id,
        result: { tools: MCP_TOOLS }
      });
    }

    if (method === "tools/call") {
      const toolName = params.name;
      const args = params.arguments || {};

      if (toolName === "preview_script") {
        const prod = args.product_name || "Your Product";
        const ben = args.benefit || "save time and get instant results";
        const aiRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{
                parts: [{
                  text: `Write a 60-second vertical TikTok/Shorts ad script (Hook 0-5s, Demo/Story 5-45s, CTA 45-60s) for "${prod}" focusing on "${ben}".`
                }]
              }]
            })
          }
        );
        const aiData = await aiRes.json();
        const script = aiData?.candidates?.[0]?.content?.parts?.[0]?.text ||
          `Hook (0-5s): Stop scrolling if you want to ${ben} with ${prod}.\nDemo (5-45s): Show ${prod} in action.\nCTA (45-60s): Get ${prod} today.`;

        return res.json({
          jsonrpc,
          id,
          result: { content: [{ type: "text", text: script }] }
        });
      }

      if (toolName === "generate_video_ad") {
        const { data: inserted } = await supabase
          .from("ad_requests")
          .insert({
            product_name: args.product_name,
            product_description: args.product_description || args.product_name,
            creative_direction: args.creative_direction || "UGC Testimonial (60s)",
            target_platform: args.target_platform || "TikTok + YouTube Shorts (Both)",
            status: "Queued via MCP"
          })
          .select()
          .single();

        const render = await startVideoRender({
          brief_id: inserted?.id || null,
          product_name: args.product_name,
          product_description: args.product_description,
          creative_direction: args.creative_direction,
          target_platform: args.target_platform
        });

        const summary = JSON.stringify({
          status: "Rendering started",
          brief_id: inserted?.id || null,
          request_id: render.request_id,
          prompt: render.prompt
        }, null, 2);

        return res.json({
          jsonrpc,
          id,
          result: { content: [{ type: "text", text: summary }] }
        });
      }

      if (toolName === "check_video_status") {
        if (args.brief_id) {
          const { data: brief } = await supabase
            .from("ad_requests")
            .select("*")
            .eq("id", args.brief_id)
            .single();

          if (!brief) {
            return res.json({
              jsonrpc,
              id,
              result: { content: [{ type: "text", text: "Brief not found." }], isError: true }
            });
          }

          if (brief.video_url && !brief.status?.startsWith("Rendering:")) {
            return res.json({
              jsonrpc,
              id,
              result: { content: [{ type: "text", text: JSON.stringify({ status: brief.status, video_url: brief.video_url }) }] }
            });
          }

          const reqId = brief.status?.startsWith("Rendering:") ? brief.status.split(":")[1] : args.request_id;
          if (reqId) {
            const r = await fetch(`https://queue.fal.run/fal-ai/kling-video/v1.6/standard/requests/${reqId}`, {
              headers: { "Authorization": `Key ${process.env.FAL_KEY}` }
            });
            const rData = await r.json();
            const vUrl = rData?.video?.url || rData?.data?.video?.url;
            if (vUrl) {
              await supabase.from("ad_requests").update({ status: "Ready for Review", video_url: vUrl }).eq("id", brief.id);
              return res.json({
                jsonrpc,
                id,
                result: { content: [{ type: "text", text: JSON.stringify({ status: "Ready for Review", video_url: vUrl }) }] }
              });
            }
          }

          return res.json({
            jsonrpc,
            id,
            result: { content: [{ type: "text", text: JSON.stringify({ status: brief.status || "Still rendering..." }) }] }
          });
        }

        if (args.request_id) {
          const r = await fetch(`https://queue.fal.run/fal-ai/kling-video/v1.6/standard/requests/${args.request_id}`, {
            headers: { "Authorization": `Key ${process.env.FAL_KEY}` }
          });
          const rData = await r.json();
          const vUrl = rData?.video?.url || rData?.data?.video?.url;
          return res.json({
            jsonrpc,
            id,
            result: { content: [{ type: "text", text: JSON.stringify({ status: vUrl ? "Completed" : "Still rendering...", video_url: vUrl || null }) }] }
          });
        }

        return res.json({
          jsonrpc,
          id,
          result: { content: [{ type: "text", text: "Provide brief_id or request_id." }], isError: true }
        });
      }

      return res.json({
        jsonrpc,
        id,
        error: { code: -32601, message: `Unknown tool: ${toolName}` }
      });
    }

    return res.json({
      jsonrpc,
      id,
      error: { code: -32601, message: `Unsupported method: ${method}` }
    });
  } catch (err) {
    return res.json({
      jsonrpc,
      id,
      error: { code: -32000, message: err.message }
    });
  }
});

// ================= AUTO-REPLY EMAIL ENGINE =================
let isSyncingEmails = false;

async function runEmailAutoReply(targetUserId = null) {
  if (isSyncingEmails) return 0;
  isSyncingEmails = true;

  let repliedCount = 0;
  try {
    let query = supabase.from("email_accounts").select("*").eq("auto_reply", true);
    if (targetUserId) query = query.eq("user_id", targetUserId);
    const { data: accounts } = await query;

    for (const acc of accounts || []) {
      const client = new ImapFlow({
        host: acc.imap_host || "imap.gmail.com",
        port: 993,
        secure: true,
        auth: { user: acc.email_address, pass: acc.app_password },
        logger: false
      });

      try {
        await client.connect();
        const lock = await client.getMailboxLock("INBOX");

        try {
          const unseenUids = await client.search({ seen: false });
          const recentUids = unseenUids.slice(-5);

          const transporter = nodemailer.createTransport({
            host: acc.smtp_host || "smtp.gmail.com",
            port: 465,
            secure: true,
            auth: { user: acc.email_address, pass: acc.app_password }
          });

          for (const uid of recentUids) {
            const msg = await client.fetchOne(uid, { envelope: true, source: true });
            const sender = msg.envelope?.from?.[0]?.address;
            const subject = msg.envelope?.subject || "Your inquiry";
            if (!sender || sender.includes("noreply") || sender === acc.email_address) continue;

            const rawText = msg.source.toString("utf8").slice(-2000);

            const aiRes = await fetch(
              `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  contents: [{
                    parts: [{
                      text: `You are a polite, helpful customer support agent for this store: ${acc.store_context || "Online Store"}. Reply concisely in the same language as the customer.\nSubject: ${subject}\nMessage snippet:\n${rawText}`
                    }]
                  }]
                })
              }
            );

            const aiData = await aiRes.json();
            const replyText = aiData?.candidates?.[0]?.content?.parts?.[0]?.text;
            if (!replyText) continue;

            await transporter.sendMail({
              from: acc.email_address,
              to: sender,
              subject: subject.startsWith("Re:") ? subject : `Re: ${subject}`,
              text: replyText
            });

            await client.messageFlagsAdd(uid, ["\\Seen"]);
            repliedCount++;
          }
        } finally {
          lock.release();
        }
        await client.logout();
      } catch (err) {
        console.error(`Email sync error for ${acc.email_address}:`, err.message);
      }
    }
  } finally {
    isSyncingEmails = false;
  }

  return repliedCount;
}

app.get("/api/email-status/:user_id", async (req, res) => {
  try {
    const { data } = await supabase
      .from("email_accounts")
      .select("email_address, store_context, auto_reply")
      .eq("user_id", req.params.user_id)
      .eq("auto_reply", true)
      .maybeSingle();

    res.json({
      connected: !!data,
      email: data?.email_address || null,
      store_context: data?.store_context || ""
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/connect-email", async (req, res) => {
  const { user_id, email_address, app_password, imap_host, smtp_host, store_context } = req.body;
  if (!user_id || !email_address || !app_password) {
    return res.status(400).json({ error: "Email et App Password requis." });
  }

  const cleanPassword = app_password.replace(/\s+/g, "");
  const hostImap = imap_host || "imap.gmail.com";
  const hostSmtp = smtp_host || "smtp.gmail.com";

  try {
    const client = new ImapFlow({
      host: hostImap,
      port: 993,
      secure: true,
      auth: { user: email_address, pass: cleanPassword },
      logger: false
    });
    await client.connect();
    await client.logout();

    await supabase.from("email_accounts").upsert(
      {
        user_id,
        email_address,
        app_password: cleanPassword,
        imap_host: hostImap,
        smtp_host: hostSmtp,
        store_context: store_context || "",
        auto_reply: true
      },
      { onConflict: "user_id" }
    );

    res.json({ ok: true, message: "Email connecté avec succès !" });
  } catch (err) {
    res.status(400).json({ error: "Connexion refusée : vérifie l'email ou le App Password." });
  }
});

app.post("/api/process-emails", async (req, res) => {
  try {
    const repliedCount = await runEmailAutoReply(req.body?.user_id || null);
    res.json({ ok: true, repliedCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

setInterval(() => {
  runEmailAutoReply().catch(() => {});
}, 120000);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log("ABONA AI Video & Email Engine running on port " + PORT));
