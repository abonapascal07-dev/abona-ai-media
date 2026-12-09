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

app.get("/", (req, res) => {
  res.json({ status: "ABONA AI Video Engine Online" });
});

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
      .update({
        status: `Rendering:${falData.request_id}`
      })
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

    if (brief.video_url) {
      return res.json({ status: "Completed", video_url: brief.video_url });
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
      await supabase
        .from("ad_requests")
        .update({
          status: "Completed",
          video_url: videoUrl
        })
        .eq("id", brief_id);

      return res.json({ status: "Completed", video_url: videoUrl });
    }

    res.json({ status: "Still rendering..." });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log("ABONA AI Video Engine running on port " + PORT));
      
