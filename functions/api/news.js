// Cloudflare Pages Function: /api/news
// ส่ง news.json ฉบับเบา (ตัดข่าวที่ซ่อน, ย่อเนื้อข่าวยาวๆ, ตัดฟิลด์ที่หน้าเว็บไม่ใช้) ให้โหลดเร็วบนมือถือ
// ไฟล์ news.json ตัวเต็มยังอยู่เหมือนเดิมสำหรับหลังบ้านและสคริปต์
const MAX_DESC = 600;

function cut(s, n) {
  if (typeof s !== "string" || s.length <= n) return s;
  return s.slice(0, n).replace(/\s+\S*$/, "") + "…";
}

export async function onRequestGet({ request, env }) {
  try {
    const res = await env.ASSETS.fetch(new URL("/news.json", request.url));
    if (!res.ok) return new Response("[]", { status: 502, headers: { "content-type": "application/json" } });
    const list = await res.json();
    const out = (Array.isArray(list) ? list : []).filter((n) => !n.hidden).map((n) => {
      const o = Object.assign({}, n);
      o.desc = cut(n.desc, MAX_DESC);
      o.descTh = cut(n.descTh, MAX_DESC);
      delete o.summary;
      return o;
    });
    return new Response(JSON.stringify(out), {
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=30" },
    });
  } catch (e) {
    return new Response("[]", { status: 502, headers: { "content-type": "application/json" } });
  }
}
