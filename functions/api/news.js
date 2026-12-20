// Cloudflare Pages Function: /api/news
// ส่ง news.json ฉบับเบาให้หน้าเว็บ: ตัดข่าวที่ซ่อน และฟิลด์ที่หน้าเว็บไม่ใช้ (เนื้อข่าวภาษาไทยยังครบ)
const TH = /[\u0E00-\u0E7F]/;
const bad = () => new Response("[]", { status: 502, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export async function onRequestGet({ request, env }) {
  try {
    const res = await env.ASSETS.fetch(new URL("/news.json", request.url));
    if (!res.ok) return bad();
    const base = (res.headers.get("etag") || "").replace(/^W\//, "").replace(/"/g, "");
    const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=30", "x-content-type-options": "nosniff" };
    if (base) {
      headers.etag = `W/"${base}-s2"`;
      // ข่าวไม่เปลี่ยน: ตอบ 304 ไม่ต้องส่งข้อมูลซ้ำ
      if ((request.headers.get("if-none-match") || "").includes(`${base}-s2`)) return new Response(null, { status: 304, headers });
    }
    const list = await res.json();
    const out = (Array.isArray(list) ? list : []).filter((n) => n && !n.hidden).map((n) => {
      const { summary, hidden, id, ...o } = n;
      if (TH.test(n.descTh || "")) delete o.desc;
      else if (!n.desc && summary) o.desc = summary;
      return o;
    });
    return new Response(JSON.stringify(out), { headers });
  } catch (e) {
    return bad();
  }
}
