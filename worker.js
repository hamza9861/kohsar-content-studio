export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/generate" && request.method === "POST") {
      try {
        const body = await request.json();

        if (env.STUDIO_PASSCODE && body.passcode !== env.STUDIO_PASSCODE) {
          return Response.json({ error: "Invalid studio passcode." }, { status: 401 });
        }

        if (!env.GEMINI_API_KEY) {
          return Response.json({ error: "GEMINI_API_KEY is not configured." }, { status: 500 });
        }

        const { postGoal, subject, notes, platform, cta, imageBase64 } = body;
        const model = env.GEMINI_MODEL || "gemini-3.1-flash-lite";

        const systemPrompt = [
          "You are the brand copywriter for Kohsar Industries (est. 1978, architectural marble & natural stone processing plant).",
          "Voice: direct, technical, industrial-minimalist, jargon-free for B2B trade and clear for domestic homeowners.",
          "Rules: Never include phone numbers or 'I-9 Islamabad' in on-image text. Never invent prices or unverified claims.",
          "Return ONLY valid JSON with keys: label (uppercase, 2-5 words), headline (uppercase, 3-6 words), caption (2-3 concise lines matching platform & CTA), hashtags (array of 6-8 targeted tags across brand, process/stone, and market intent)."
        ].join(" ");

        const userText = [
          `Post Goal: ${postGoal || "Brand awareness"}`,
          `Image Shows: ${subject || "Stone processing plant"}`,
          notes ? `Extra Details: ${notes}` : "",
          `Platform: ${platform || "Meta Feed 4:5"}`,
          `Call to Action: ${cta || "Meta Instant Form - Get Quote"}`
        ].filter(Boolean).join("\n");

        const parts = [{ text: userText }];
        if (imageBase64) {
          parts.push({
            inline_data: { mime_type: "image/jpeg", data: imageBase64 }
          });
        }

        const apiRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              system_instruction: { parts: [{ text: systemPrompt }] },
              contents: [{ role: "user", parts }],
              generationConfig: {
                temperature: 0.5,
                maxOutputTokens: 350,
                responseMimeType: "application/json"
              }
            })
          }
        );

        if (!apiRes.ok) {
          const errText = await apiRes.text();
          return Response.json({ error: "Gemini API error", details: errText }, { status: apiRes.status });
        }

        const data = await apiRes.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
        return Response.json(JSON.parse(rawText));
      } catch (err) {
        return Response.json({ error: err.message || "Unexpected error" }, { status: 500 });
      }
    }

    return new Response("Not Found", { status: 404 });
  }
};
