export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    // 1. Health check to verify R2 & Gemini setup
    if (path === "/api/health" && request.method === "GET") {
      return Response.json({
        ok: true,
        r2Connected: Boolean(env.KOHSAR_ASSETS),
        aiConfigured: Boolean(env.GEMINI_API_KEY),
        passcodeEnabled: Boolean(env.STUDIO_PASSCODE)
      });
    }

    // 2. List all uploaded logos & photos from R2
    if (path === "/api/assets" && request.method === "GET") {
      if (!env.KOHSAR_ASSETS) {
        return Response.json({ error: "R2 bucket KOHSAR_ASSETS is not bound." }, { status: 500 });
      }
      const listed = await env.KOHSAR_ASSETS.list({ include: ["customMetadata", "httpMetadata"] });
      const items = listed.objects.map((obj) => ({
        key: obj.key,
        name: obj.customMetadata?.name || obj.key,
        category: obj.customMetadata?.category || "Machinery",
        role: obj.customMetadata?.role || "photo",
        service: obj.customMetadata?.service || "",
        uploaded: obj.uploaded,
        url: `/api/assets/${encodeURIComponent(obj.key)}`
      }));
      return Response.json({ items });
    }

    // 3. Upload a new logo or plant/stone photo to R2
    if (path === "/api/assets" && request.method === "POST") {
      if (!env.KOHSAR_ASSETS) {
        return Response.json({ error: "R2 bucket KOHSAR_ASSETS is not bound." }, { status: 500 });
      }
      try {
        const formData = await request.formData();
        const passcode = request.headers.get("x-studio-passcode") || formData.get("passcode");
        if (env.STUDIO_PASSCODE && passcode !== env.STUDIO_PASSCODE) {
          return Response.json({ error: "Invalid studio passcode." }, { status: 401 });
        }

        const file = formData.get("file");
        if (!file || typeof file === "string") {
          return Response.json({ error: "No image file provided." }, { status: 400 });
        }

        const role = (formData.get("role") || "photo").toString();
        const name = (formData.get("name") || file.name || "Untitled").toString().trim();
        const category = (formData.get("category") || "Machinery").toString().trim();
        const service = (formData.get("service") || "").toString().trim();

        const safeName = (file.name || "image.jpg").toLowerCase().replace(/[^a-z0-9._-]/g, "-");
        const key =
          role === "logo-dark" ? "logo-dark" :
          role === "logo-light" ? "logo-light" :
          `photo-${Date.now()}-${safeName}`;

        await env.KOHSAR_ASSETS.put(key, await file.arrayBuffer(), {
          httpMetadata: { contentType: file.type || "image/jpeg" },
          customMetadata: { name, category, role, service }
        });

        return Response.json({
          ok: true,
          item: {
            key,
            name,
            category,
            role,
            service,
            url: `/api/assets/${encodeURIComponent(key)}`
          }
        });
      } catch (err) {
        return Response.json({ error: err.message || "Upload failed." }, { status: 500 });
      }
    }

    // 4. Serve or delete a specific asset by key
    if (path.startsWith("/api/assets/")) {
      if (!env.KOHSAR_ASSETS) {
        return Response.json({ error: "R2 bucket KOHSAR_ASSETS is not bound." }, { status: 500 });
      }
      const key = decodeURIComponent(path.slice("/api/assets/".length));

      if (request.method === "GET") {
        const obj = await env.KOHSAR_ASSETS.get(key);
        if (!obj) return new Response("Not Found", { status: 404 });
        const headers = new Headers();
        obj.writeHttpMetadata(headers);
        headers.set("etag", obj.httpEtag);
        headers.set("cache-control", key.startsWith("logo-") ? "no-cache" : "public, max-age=86400");
        return new Response(obj.body, { headers });
      }

      if (request.method === "DELETE") {
        const passcode = request.headers.get("x-studio-passcode");
        if (env.STUDIO_PASSCODE && passcode !== env.STUDIO_PASSCODE) {
          return Response.json({ error: "Invalid studio passcode." }, { status: 401 });
        }
        await env.KOHSAR_ASSETS.delete(key);
        return Response.json({ ok: true, deleted: key });
      }
    }

    // 5. Gemini AI Copywriter endpoint
    if (path === "/api/generate" && request.method === "POST") {
      try {
        const body = await request.json();
        const passcode = request.headers.get("x-studio-passcode") || body.passcode;
        if (env.STUDIO_PASSCODE && passcode !== env.STUDIO_PASSCODE) {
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
          parts.push({ inline_data: { mime_type: "image/jpeg", data: imageBase64 } });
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
