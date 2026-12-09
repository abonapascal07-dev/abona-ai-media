const express = require("express");
const cors = require("cors");
const { createClient } = require("@supabase/supabase-js");

const app = express();
app.use(cors({ origin: "https://abona-ai-media.vercel.app" }));
app.use(express.json());

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const YOUTUBE_REDIRECT_URI = "https://abona-ai-media.onrender.com/auth/youtube/callback";
const FRONTEND_URL = "https://abona-ai-media.vercel.app";

app.get("/", (req, res) => {
  res.json({ status: "ABONA AI Video Engine Online" });
});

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

app.post("/api/generate-video", async (req, res) => {
  const { brief_id, product_name, product_description, creative_direction, target_platform } = req.body;

  if (!brief_id || !product_name) {
    return res.status(400).json({ error: "Missing brief_id or product_name" });
  }

  try {
    await supabase
      .from("ad_requests")
      .update({ status: "Generating AI Script..." })
      .eq("id", brief_id);

    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{
            parts: [{
              text: `Write a punchy, high-converting vertical commercial visual prompt (9:16) for ${target_platform}. Style: ${creative_direction}. Product: ${product_name}. Details: ${product_description}. Describe realistic lighting, camera motion, and product showcase in under 800 characters. Output ONLY the visual prompt.`
            }]
          }]
        })
      }
    );

    const geminiData = await geminiRes.json();
    const videoPrompt =
      geminiData?.candidates?.[0]?.content?.parts?.[0]?.text ||
      `${creative_direction} commercial video for ${product_name}: ${product_description}`;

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

    await supabase
      .from("ad_requests")
      .update({ status: `Rendering:${falData.request_id}` })
      .eq("id", brief_id);

    res.json({ ok: true, request_id: falData.request_id });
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

// Nouvelle route : publier uniquement après confirmation explicite dans le chat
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

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log("ABONA AI Video Engine running on port " + PORT));
