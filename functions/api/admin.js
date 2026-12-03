// Cloudflare Pages Function: /api/admin
const GH = "https://api.github.com";
const FESTIVALS = ["none", "newyear", "christmas", "valentine", "songkran", "halloween", "cny"];
const DEFAULT_SETTINGS = { oaId: "", lineUrl: "", siteTitle: "WWN NEWS", siteTagline: "ข่าวแปลไทย", brandIcon: "◈", festival: "none" };
const MAX_DEPLOY_CHARS = 900000;

/* ---------- helpers ---------- */
function b64encodeUtf8(str) {
  var bytes = new TextEncoder().encode(str), binary = "", chunk = 0x8000;
  for (var i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return btoa(binary);
}
function b64decodeUtf8(str) {
  var binary = atob(str.replace(/\n/g, "")), bytes = new Uint8Array(binary.length);
  for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
function jsonRes(obj, status) {
  return new Response(JSON.stringify(obj), { status: status || 200, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function clip(s, n) { return String(s == null ? "" : s).trim().slice(0, n); }
function isHttpUrl(s) {
  try { var u = new URL(s); return u.protocol === "http:" || u.protocol === "https:"; } catch (e) { return false; }
}
// เทียบรหัสผ่านแบบใช้เวลาเท่ากันเสมอ (กัน timing attack)
function safeEqual(a, b) {
  a = String(a == null ? "" : a); b = String(b == null ? "" : b);
  var diff = a.length ^ b.length, n = Math.max(a.length, b.length);
  for (var i = 0; i < n; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}
// path ที่วางไฟล์ได้: ห้าม .. / โฟลเดอร์ .git / .github (กันเขียนทับ workflow ที่เข้าถึง secrets)
function safePath(p) {
  p = String(p || "").trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (!p || p.length > 200) return null;
  var parts = p.split("/");
  for (var i = 0; i < parts.length; i++) if (!parts[i] || parts[i] === "." || parts[i] === "..") return null;
  var top = parts[0].toLowerCase();
  if (top === ".git" || top === ".github") return null;
  return p;
}

/* ---------- GitHub ---------- */
function ghHeaders(env, accept) {
  return { Authorization: "Bearer " + env.GITHUB_TOKEN, Accept: accept || "application/vnd.github+json", "User-Agent": "wwn-admin", "X-GitHub-Api-Version": "2022-11-28" };
}
function contentsUrl(env, path) {
  return GH + "/repos/" + env.GITHUB_REPO + "/contents/" + path.split("/").map(encodeURIComponent).join("/");
}
// อ่านไฟล์ข้อความ (รองรับไฟล์ > 1MB ที่ GitHub ไม่ส่ง content มาให้)
async function ghReadText(env, path) {
  var url = contentsUrl(env, path);
  var r = await fetch(url, { headers: ghHeaders(env) });
  if (!r.ok) return { ok: false, status: r.status, body: await r.text() };
  var j = await r.json();
  if (Array.isArray(j)) return { ok: false, status: 422, body: "path นี้เป็นโฟลเดอร์" };
  var text;
  if (j.content) {
    text = b64decodeUtf8(j.content);
  } else {
    var raw = await fetch(url, { headers: ghHeaders(env, "application/vnd.github.raw+json") });
    if (!raw.ok) return { ok: false, status: raw.status, body: await raw.text() };
    text = await raw.text();
  }
  return { ok: true, sha: j.sha, text: text };
}
async function ghReadJson(env, path) {
  var f = await ghReadText(env, path);
  if (!f.ok) return f;
  try { return { ok: true, sha: f.sha, content: JSON.parse(f.text) }; }
  catch (e) { return { ok: false, status: 422, body: path + " ไม่ใช่ JSON ที่ถูกต้อง" }; }
}
async function ghWriteText(env, path, text, sha, message) {
  var body = { message: message, content: b64encodeUtf8(text) };
  if (sha) body.sha = sha;
  var r = await fetch(contentsUrl(env, path), {
    method: "PUT",
    headers: Object.assign({ "Content-Type": "application/json" }, ghHeaders(env)),
    body: JSON.stringify(body),
  });
  return { ok: r.ok, status: r.status, body: await r.text() };
}
// อ่าน-แก้-เขียน JSON โดยลองใหม่เมื่อชนกับ commit อื่น (เช่น GitHub Actions ที่ดึงข่าวพร้อมกัน)
// mutate(content) ต้องคืน { content } หรือ { error, status }
async function updateJson(env, path, mutate, message, create) {
  var last = { ok: false, status: 500, body: "unknown" };
  for (var i = 0; i < 3; i++) {
    var f = await ghReadJson(env, path);
    if (!f.ok) {
      if (f.status === 404 && create !== undefined) f = { ok: true, sha: null, content: create };
      else return f;
    }
    var m = mutate(f.content);
    if (m.error) return { ok: false, status: m.status || 400, error: m.error, local: true };
    last = await ghWriteText(env, path, JSON.stringify(m.content, null, 2), f.sha, message);
    if (last.ok) return last;
    if (last.status !== 409 && last.status !== 422) break;
    await sleep(300 * (i + 1));
  }
  return last;
}
function writeResult(put, extra) {
  if (put.ok) return jsonRes(Object.assign({ ok: true }, extra || {}));
  if (put.local) return jsonRes({ ok: false, error: put.error }, put.status);
  return jsonRes({ ok: false, error: "GitHub ตอบกลับ " + put.status + " — ลองใหม่อีกครั้ง", detail: String(put.body || "").slice(0, 300) }, 502);
}
async function getLastRun(env) {
  if (!env.WORKFLOW_FILE) return null;
  try {
    var rr = await fetch(GH + "/repos/" + env.GITHUB_REPO + "/actions/workflows/" + encodeURIComponent(env.WORKFLOW_FILE) + "/runs?per_page=1", { headers: ghHeaders(env) });
    var rj = await rr.json();
    var run = rj.workflow_runs && rj.workflow_runs[0];
    return run ? { status: run.status, conclusion: run.conclusion, created_at: run.created_at, html_url: run.html_url } : null;
  } catch (e) { return null; }
}

/* ---------- handler ---------- */
export async function onRequestPost(ctx) {
  try { return await handle(ctx); }
  catch (e) { return jsonRes({ ok: false, error: "เซิร์ฟเวอร์ผิดพลาด: " + (e && e.message ? e.message : String(e)) }, 500); }
}

async function handle(ctx) {
  var env = ctx.env, data;
  try { data = await ctx.request.json(); } catch (e) { return jsonRes({ ok: false, error: "ข้อมูลที่ส่งมาไม่ถูกต้อง" }, 400); }
  if (!data || typeof data !== "object") return jsonRes({ ok: false, error: "ข้อมูลที่ส่งมาไม่ถูกต้อง" }, 400);

  if (!env.ADMIN_PASSWORD) return jsonRes({ ok: false, error: "ยังไม่ได้ตั้งค่า ADMIN_PASSWORD ใน Cloudflare" }, 500);
  if (!safeEqual(data.password, env.ADMIN_PASSWORD)) {
    await sleep(700); // หน่วงเวลา ลดการเดารหัสรัวๆ
    return jsonRes({ ok: false, error: "รหัสผ่านไม่ถูกต้อง" }, 401);
  }
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) return jsonRes({ ok: false, error: "ยังไม่ได้ตั้งค่า GITHUB_TOKEN / GITHUB_REPO ใน Cloudflare" }, 500);

  var action = data.action;

  if (action === "status") {
    var res = await Promise.all([ghReadJson(env, "news.json"), ghReadJson(env, "sent_news.json"), ghReadJson(env, "settings.json"), getLastRun(env)]);
    var news = res[0], sentFile = res[1], settingsFile = res[2];
    var list = news.ok && Array.isArray(news.content) ? news.content : null;
    return jsonRes({
      ok: true,
      newsCount: list ? list.length : null,
      hiddenCount: list ? list.filter(function (n) { return n.hidden; }).length : null,
      latestNews: list ? list.slice(0, 300).map(function (n) {
        return { title: n.titleTh || n.title, cat: n.cat, date: n.date, url: n.url, hidden: !!n.hidden, breaking: !!n.breaking };
      }) : [],
      lastRun: res[3],
      sentCount: sentFile.ok && Array.isArray(sentFile.content) ? sentFile.content.length : null,
      settings: settingsFile.ok ? Object.assign({}, DEFAULT_SETTINGS, settingsFile.content) : DEFAULT_SETTINGS,
      config: { workflow: !!env.WORKFLOW_FILE, line: !!env.LINE_CHANNEL_ACCESS_TOKEN },
      warning: list ? undefined : "อ่าน news.json ไม่สำเร็จ (" + news.status + ")",
    });
  }

  if (action === "run-now") {
    if (!env.WORKFLOW_FILE) return jsonRes({ ok: false, error: "ยังไม่ได้ตั้งค่า WORKFLOW_FILE ใน Cloudflare" }, 500);
    var r1 = await fetch(GH + "/repos/" + env.GITHUB_REPO + "/actions/workflows/" + encodeURIComponent(env.WORKFLOW_FILE) + "/dispatches", {
      method: "POST",
      headers: Object.assign({ "Content-Type": "application/json" }, ghHeaders(env)),
      body: JSON.stringify({ ref: env.GITHUB_BRANCH || "main", inputs: { dry_run: String(data.dryRun !== false) } }), // ไม่ระบุ = โหมดทดสอบ (ปลอดภัยไว้ก่อน)
    });
    var b1 = await r1.text();
    return jsonRes({ ok: r1.ok, status: r1.status, body: b1.slice(0, 300), error: r1.ok ? undefined : "GitHub ตอบกลับ " + r1.status });
  }

  if (action === "hide" || action === "unhide") {
    var target = clip(data.url, 2000);
    if (!target) return jsonRes({ ok: false, error: "ไม่ได้ระบุข่าว" }, 400);
    var putH = await updateJson(env, "news.json", function (list) {
      if (!Array.isArray(list)) return { error: "รูปแบบ news.json ไม่ถูกต้อง", status: 500 };
      var item = list.filter(function (n) { return n.url === target; })[0];
      if (!item) return { error: "ไม่พบข่าวนี้ (อาจถูกลบออกไปแล้ว)", status: 404 };
      item.hidden = action === "hide";
      return { content: list };
    }, "admin: " + action + " " + target.slice(0, 120));
    return writeResult(putH);
  }

  if (action === "breaking") {
    var titleTh = clip(data.titleTh, 300), titleEn = clip(data.titleEn, 300);
    if (!titleTh && !titleEn) return jsonRes({ ok: false, error: "กรอกหัวข้อข่าวก่อน" }, 400);
    var imgIn = clip(data.img, 1000), urlIn = clip(data.url, 1000);
    if (imgIn && !isHttpUrl(imgIn)) return jsonRes({ ok: false, error: "ลิงก์รูปต้องขึ้นต้นด้วย http:// หรือ https://" }, 400);
    if (urlIn && !isHttpUrl(urlIn)) return jsonRes({ ok: false, error: "ลิงก์ต้นฉบับต้องขึ้นต้นด้วย http:// หรือ https://" }, 400);
    var now = Date.now();
    var item2 = {
      id: 0,
      title: titleEn || titleTh || "Breaking news",
      titleTh: titleTh || titleEn || "ข่าวด่วน",
      cat: clip(data.cat, 40) || "ด่วน",
      date: new Date(now).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
      ts: now,
      img: imgIn || ("https://picsum.photos/seed/" + now + "/800/600"),
      desc: clip(data.descEn, 3000) || clip(data.descTh, 3000),
      descTh: clip(data.descTh, 3000) || clip(data.descEn, 3000),
      url: urlIn || ("https://wwn-news.pages.dev/#breaking-" + now),
      breaking: true,
    };
    var put2 = await updateJson(env, "news.json", function (list) {
      if (!Array.isArray(list)) return { error: "รูปแบบ news.json ไม่ถูกต้อง", status: 500 };
      list.unshift(item2);
      list.forEach(function (n, i) { n.id = i + 1; });
      return { content: list };
    }, "admin: add breaking news");
    if (!put2.ok) return writeResult(put2);

    var lineResult = null;
    if (data.sendLine) {
      if (!env.LINE_CHANNEL_ACCESS_TOKEN) {
        lineResult = { ok: false, error: "ยังไม่ได้ตั้งค่า LINE_CHANNEL_ACCESS_TOKEN" };
      } else {
        try {
          var text = ("🚨 ข่าวด่วน\n\n" + item2.titleTh + "\n" + item2.descTh + "\n\nอ่านเพิ่มเติม: " + item2.url).slice(0, 4900);
          var r2 = await fetch("https://api.line.me/v2/bot/message/broadcast", {
            method: "POST",
            headers: { Authorization: "Bearer " + env.LINE_CHANNEL_ACCESS_TOKEN, "Content-Type": "application/json" },
            body: JSON.stringify({ messages: [{ type: "text", text: text }] }),
          });
          lineResult = { ok: r2.ok, status: r2.status };
          // จดว่าส่งแล้ว กันรอบอัตโนมัติ (push_line.py) ส่งข่าวเดิมซ้ำเข้า LINE อีก
          if (r2.ok) {
            await updateJson(env, "sent_news.json", function (arr) {
              arr = Array.isArray(arr) ? arr : [];
              arr.push(item2.url);
              return { content: arr.slice(-300) };
            }, "admin: mark breaking as sent", []);
          }
        } catch (e) { lineResult = { ok: false, error: "เชื่อมต่อ LINE ไม่สำเร็จ" }; }
      }
    }
    return jsonRes({ ok: true, lineResult: lineResult });
  }

  if (action === "announcement") {
    var payload = { text: clip(data.text, 500), show: !!data.show, updatedAt: Date.now() };
    var put3 = await updateJson(env, "announcement.json", function () { return { content: payload }; }, "admin: update announcement", {});
    return writeResult(put3);
  }

  if (action === "settings") {
    var S = data.settings && typeof data.settings === "object" ? data.settings : {};
    var next = {};
    if ("siteTitle" in S) next.siteTitle = clip(S.siteTitle, 60);
    if ("siteTagline" in S) next.siteTagline = clip(S.siteTagline, 120);
    if ("brandIcon" in S) next.brandIcon = clip(S.brandIcon, 16);
    if ("oaId" in S) next.oaId = clip(S.oaId, 40);
    if ("lineUrl" in S) {
      next.lineUrl = clip(S.lineUrl, 300);
      if (next.lineUrl && !isHttpUrl(next.lineUrl)) return jsonRes({ ok: false, error: "ลิงก์ LINE ต้องขึ้นต้นด้วย https://" }, 400);
    }
    if ("festival" in S) {
      if (FESTIVALS.indexOf(S.festival) < 0) return jsonRes({ ok: false, error: "โหมดเทศกาลไม่ถูกต้อง" }, 400);
      next.festival = S.festival;
    }
    var put4 = await updateJson(env, "settings.json", function (cur) {
      return { content: Object.assign({}, DEFAULT_SETTINGS, cur && typeof cur === "object" ? cur : {}, next) };
    }, "admin: update settings", {});
    return writeResult(put4);
  }

  if (action === "deploy") {
    var path = safePath(data.path);
    if (!path) return jsonRes({ ok: false, error: "path ไม่ถูกต้อง หรือเป็นโฟลเดอร์ที่ไม่อนุญาต (.git, .github)" }, 400);
    if (typeof data.content !== "string" || !data.content.length) return jsonRes({ ok: false, error: "ไม่มีเนื้อหาไฟล์ที่จะวาง" }, 400);
    if (data.content.length > MAX_DEPLOY_CHARS) return jsonRes({ ok: false, error: "ไฟล์ใหญ่เกินไป (สูงสุดราว 900,000 ตัวอักษร)" }, 413);
    var message = clip(data.message, 200) || ("admin: deploy " + path);
    var written = null, created = false;
    for (var t = 0; t < 3; t++) {
      var cur = await fetch(contentsUrl(env, path), { headers: ghHeaders(env) });
      var sha = null;
      if (cur.ok) {
        var cj = await cur.json();
        if (Array.isArray(cj)) return jsonRes({ ok: false, error: "path นี้เป็นโฟลเดอร์ ไม่ใช่ไฟล์" }, 400);
        sha = cj.sha;
      } else if (cur.status !== 404) {
        return jsonRes({ ok: false, error: "อ่านไฟล์เดิมไม่สำเร็จ (" + cur.status + ")" }, 502);
      }
      created = !sha;
      written = await ghWriteText(env, path, data.content, sha, message);
      if (written.ok || (written.status !== 409 && written.status !== 422)) break;
      await sleep(300 * (t + 1));
    }
    return jsonRes({
      ok: written.ok, status: written.status, created: created,
      error: written.ok ? undefined : "GitHub ตอบกลับ " + written.status,
      detail: written.ok ? undefined : String(written.body || "").slice(0, 300),
    }, written.ok ? 200 : 502);
  }

  return jsonRes({ ok: false, error: "ไม่รู้จัก action นี้" }, 400);
}
