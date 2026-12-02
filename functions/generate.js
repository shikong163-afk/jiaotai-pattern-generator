const AGNES_URL = "https://api.agnes-ai.cn/v1/images/generations";
const MODEL = "agnes-image-2.5-flash";
const MAX_PROMPT = 2000;

function originAllowed(origin) {
  if (!origin || origin === "null") return true;
  if (origin === "https://shikong163-afk.github.io") return true;
  if (origin.endsWith(".pages.dev") || origin.includes("jiaotai-pattern-generator.pages.dev")) return true;
  if (origin.startsWith("http://127.0.0.1:") || origin.startsWith("http://localhost:")) return true;
  return false;
}

function corsHeaders(origin) {
  const value =
    originAllowed(origin) && origin && origin !== "null"
      ? origin
      : "https://shikong163-afk.github.io";
  return {
    "Access-Control-Allow-Origin": value,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
    "Cache-Control": "no-store",
  };
}

function json(body, status, headers) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}

function normalize(size, ratio) {
  if (!["1K", "2K", "3K", "4K", "1024x1024", "1024x768"].includes(size)) size = "1K";
  if (!["1:1", "3:4", "4:3", "16:9", "9:16", "2:3", "3:2", "21:9"].includes(ratio)) ratio = "1:1";
  return { size, ratio };
}

function parseFormBody(text) {
  const data = {};
  new URLSearchParams(String(text || "")).forEach((value, key) => {
    if (!Object.prototype.hasOwnProperty.call(data, key)) data[key] = value;
  });
  return data;
}

// 读 POST 正文：先按 JSON 解析，失败再按表单解析。
// 微信 wx.request 在个别真机上会把对象写成表单编码，只调 request.json() 会立刻 400。
export async function parseRequestBody(request) {
  let text = "";
  try {
    text = await request.text();
  } catch {
    return null;
  }
  const body = String(text || "").trim();
  if (!body) return {};
  try {
    const parsed = JSON.parse(body);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {
    // 落到表单解析。
  }
  // 不依赖声明的 Content-Type，表单形状的正文一样接收。
  if (/^[^=&\s]+=/.test(body)) return parseFormBody(body);
  return null;
}

async function generate(env, prompt, size, ratio, headers, extras = {}) {
  if (!env.AGNES_API_KEY) return json({ error: "server_misconfigured" }, 503, headers);
  prompt = String(prompt || "").trim();
  if (!prompt || prompt.length > MAX_PROMPT) return json({ error: "invalid_prompt" }, 400, headers);
  ({ size, ratio } = normalize(String(size || "1K"), String(ratio || "1:1")));

  // Keep each request unique so edge/browser caches cannot reuse the first sample.
  const seed = Number(extras.seed) || 0;
  const nonce = String(extras.nonce || "").slice(0, 64);
  if (seed || nonce) {
    const tag = `[var seed=${seed || "-"} id=${nonce || Date.now()}]`;
    if (!prompt.includes(tag)) prompt = `${prompt} ${tag}`.slice(0, MAX_PROMPT);
  }

  const upstream = await fetch(AGNES_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.AGNES_API_KEY}`,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
    body: JSON.stringify({
      model: MODEL,
      prompt,
      size,
      ratio,
      extra_body: { response_format: "url" },
    }),
  });
  const text = await upstream.text();
  if (!upstream.ok) {
    return json(
      { error: "upstream_error", status: upstream.status, detail: text.slice(0, 300) },
      502,
      headers
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return json({ error: "bad_upstream_json" }, 502, headers);
  }
  const imageUrl = parsed?.data?.[0]?.url;
  if (!imageUrl) return json({ error: "empty_image" }, 502, headers);
  return json(
    { url: imageUrl, model: MODEL, provider: "agnes", seed: seed || undefined, nonce: nonce || undefined },
    200,
    { ...headers, "Cache-Control": "no-store, no-cache, must-revalidate", Pragma: "no-cache" }
  );
}

export async function onRequest(context) {
  const { request, env } = context;
  const origin = request.headers.get("Origin") || "";
  const headers = corsHeaders(origin);
  const url = new URL(request.url);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers });
  }

  if (request.method === "GET") {
    return generate(
      env,
      url.searchParams.get("prompt") || "",
      url.searchParams.get("size") || "1K",
      url.searchParams.get("ratio") || "1:1",
      headers,
      {
        seed: url.searchParams.get("seed"),
        nonce: url.searchParams.get("nonce") || url.searchParams.get("_"),
      }
    );
  }

  if (request.method === "POST") {
    const data = await parseRequestBody(request);
    if (!data) {
      return json({ error: "invalid_json" }, 400, headers);
    }
    return generate(env, data.prompt, data.size, data.ratio, headers, {
      seed: data.seed,
      nonce: data.nonce,
    });
  }

  return json({ error: "method_not_allowed" }, 405, headers);
}
