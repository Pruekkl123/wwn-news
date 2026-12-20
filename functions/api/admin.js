// Cloudflare Pages Function: /api/admin (v2.9 — Google login + Just Studio)
const GH = "https://api.github.com";
// Client ID ของปุ่ม Google ใน admin.html (ไม่ใช่ความลับ) เปลี่ยนได้ด้วยตัวแปร GOOGLE_CLIENT_ID
const GOOGLE_CLIENT_ID = "487168849435-ovco7qihv0qfaarc3qs7jdhq714dlmc9.apps.googleusercontent.com";

// เทียบรหัสผ่านผ่าน SHA-256 เพื่อไม่ให้เวลาที่ใช้ตอบบอกใบ้รหัส
async function samePassword(a, b) {
  if (typeof a !== "string" || !a || !b) return false;
  var enc = new TextEncoder();
  var h = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(a)), crypto.subtle.digest("SHA-256", enc.encode(b))]);
  var x = new Uint8Array(h[0]), y = new Uint8Array(h[1]), d = 0;
  for (var i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}

// รับเฉพาะ token ที่ออกให้เว็บนี้ อีเมลยืนยันแล้ว ยังไม่หมดอายุ และอยู่ใน ADMIN_EMAILS
async function googleAdmin(env, idToken) {
  var admins = (env.ADMIN_EMAILS || "").split(",").map(function (e) { return e.trim().toLowerCase(); }).filter(Boolean);
  if (typeof idToken !== "string" || !idToken || !admins.length) return false;
  try {
    var r = await fetch("https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(idToken));
    if (!r.ok) return false;
    var d = await r.json();
    return d.aud === (env.GOOGLE_CLIENT_ID || GOOGLE_CLIENT_ID)
      && /^(https:\/\/)?accounts\.google\.com$/.test(d.iss || "")
      && String(d.email_verified) === "true"
      && Number(d.exp) * 1000 > Date.now()
      && admins.indexOf(String(d.email || "").toLowerCase()) >= 0;
  } catch (e) { return false; }
}

function httpUrl(u) {
  try { var x = new URL(String(u || "")); return /^https?:$/.test(x.protocol) ? x.href : ""; } catch (e) { return ""; }
}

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
  return new Response(JSON.stringify(obj), { status: status || 200, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}
function ghHeaders(env) {
  return { Authorization: "Bearer " + env.GITHUB_TOKEN, Accept: "application/vnd.github+json", "User-Agent": "wwn-admin" };
}
function cUrl(env, path) {
  return GH + "/repos/" + env.GITHUB_REPO + "/contents/" + path;
}

async function ghGetText(env, path) {
  var url = cUrl(env, path);
  var r = await fetch(url, { headers: ghHeaders(env) });
  if (!r.ok) return { ok: false, status: r.status, body: await r.text() };
  var j = await r.json();
  if (Array.isArray(j)) return { ok: false, status: 400, body: "path นี้เป็นโฟลเดอร์" };
  var text;
  if (j.content && j.encoding === "base64") {
    text = b64decodeUtf8(j.content);
  } else {
    var rr = await fetch(url, { headers: Object.assign({}, ghHeaders(env), { Accept: "application/vnd.github.raw+json" }) });
    if (!rr.ok) return { ok: false, status: rr.status, body: await rr.text() };
    text = await rr.text();
  }
  return { ok: true, sha: j.sha, text: text };
}
async function ghGetFile(env, path) {
  var f = await ghGetText(env, path);
  if (!f.ok) return f;
  try { return { ok: true, sha: f.sha, content: JSON.parse(f.text) }; }
  catch (e) { return { ok: false, status: 500, body: "JSON ใน " + path + " เสีย: " + e.message }; }
}
async function ghGetSha(env, path) {
  var r = await fetch(cUrl(env, path), { headers: ghHeaders(env) });
  if (!r.ok) return { ok: false, status: r.status };
  var j = await r.json();
  return { ok: !Array.isArray(j), sha: j.sha };
}
async function ghPutRaw(env, path, text, sha, message) {
  var body = { message: message, content: b64encodeUtf8(text) };
  if (sha) body.sha = sha;
  var r = await fetch(cUrl(env, path), {
    method: "PUT",
    headers: Object.assign({ "Content-Type": "application/json" }, ghHeaders(env)),
    body: JSON.stringify(body),
  });
  return { ok: r.ok, status: r.status, body: await r.text() };
}
function ghPutFile(env, path, content, sha, message) {
  return ghPutRaw(env, path, JSON.stringify(content, null, 2), sha, message);
}
async function ghDelete(env, path, sha, message) {
  var r = await fetch(cUrl(env, path), {
    method: "DELETE",
    headers: Object.assign({ "Content-Type": "application/json" }, ghHeaders(env)),
    body: JSON.stringify({ message: message, sha: sha }),
  });
  return { ok: r.ok, status: r.status, body: await r.text() };
}

var DEFAULT_SETTINGS = { oaId: "", lineUrl: "", siteTitle: "WWN NEWS", siteTagline: "ข่าวแปลไทย", brandIcon: "◈", festival: "none", activeVersion: "", previousVersion: "" };

function vName(n) {
  var s = String(n || "").trim().replace(/\.html$/i, "");
  return /^v2\.5\.\d+$/i.test(s) || s === "_previous" ? s : null;
}

async function setActive(env, name, mode) {
  var sf = await ghGetFile(env, "settings.json");
  var s = Object.assign({}, DEFAULT_SETTINGS, sf.ok ? sf.content : {});
  if (mode === "switch") { s.previousVersion = s.activeVersion || ""; s.activeVersion = name; }
  else if (mode === "restore") { var p = s.previousVersion || ""; s.previousVersion = s.activeVersion || ""; s.activeVersion = p; }
  else s.activeVersion = name;
  s.activeAt = Date.now();
  return ghPutFile(env, "settings.json", s, sf.ok ? sf.sha : null, "admin: active version " + (s.activeVersion || "-"));
}

async function getNextVersionName(env) {
  var lr = await fetch(cUrl(env, "versions"), { headers: ghHeaders(env) });
  var arr = lr.ok ? await lr.json() : [];
  var max = 0;
  (Array.isArray(arr) ? arr : []).forEach(function (f) {
    var m = /^v2\.5\.(\d+)\.html$/i.exec(f.name || "");
    if (m) { var n = parseInt(m[1], 10); if (n > max) max = n; }
  });
  return "v2.5." + (max + 1);
}

export async function onRequestPost(ctx) {
  try {
    return await handle(ctx);
  } catch (e) {
    return jsonRes({ ok: false, error: "เซิร์ฟเวอร์ผิดพลาด: " + (e && e.message ? e.message : String(e)) }, 500);
  }
}

async function handle(ctx) {
  var request = ctx.request;
  var env = Object.assign({ GITHUB_REPO: "Pruekkl123/wwn-news", WORKFLOW_FILE: "daily_news.yml" }, ctx.env);
  var data;
  try { data = await request.json(); } catch (e) { return jsonRes({ error: "bad json" }, 400); }

  if (!data || typeof data !== "object") return jsonRes({ error: "bad json" }, 400);

  var authed = data.idToken ? await googleAdmin(env, data.idToken) : await samePassword(data.password, env.ADMIN_PASSWORD);
  if (!authed) {
    await new Promise(function (r) { setTimeout(r, 800); }); // หน่วงการเดารหัส
    if (data.idToken) return jsonRes({ error: "บัญชี Google นี้ไม่มีสิทธิ์เข้าใช้งาน" }, 401);
    return jsonRes({ error: env.ADMIN_PASSWORD ? "รหัสผ่านไม่ถูกต้อง" : "ยังไม่ได้ตั้ง ADMIN_PASSWORD ใน Cloudflare" }, 401);
  }
  if (!env.GITHUB_TOKEN) return jsonRes({ error: "ยังไม่ได้ตั้ง GITHUB_TOKEN ใน Cloudflare" }, 500);

  var action = data.action;

  if (action === "status") {
    var news = await ghGetFile(env, "news.json");
    var lastRun = null;
    try {
      var rr = await fetch(GH + "/repos/" + env.GITHUB_REPO + "/actions/workflows/" + env.WORKFLOW_FILE + "/runs?per_page=1", { headers: ghHeaders(env) });
      var rj = await rr.json();
      var run = rj.workflow_runs && rj.workflow_runs[0];
      if (run) lastRun = { status: run.status, conclusion: run.conclusion, created_at: run.created_at, html_url: run.html_url };
    } catch (e) {}
    var sentCount = null;
    var sentFile = await ghGetFile(env, "sent_news.json");
    if (sentFile.ok) sentCount = sentFile.content.length;
    var settingsFile = await ghGetFile(env, "settings.json");
    var settings = settingsFile.ok ? Object.assign({}, DEFAULT_SETTINGS, settingsFile.content) : DEFAULT_SETTINGS;
    return jsonRes({
      ok: true,
      newsCount: news.ok ? news.content.length : null,
      hiddenCount: news.ok ? news.content.filter(function (n) { return n.hidden; }).length : null,
      latestNews: news.ok ? news.content.slice(0, 300).map(function (n) { return { title: n.titleTh || n.title, cat: n.cat, date: n.date, url: n.url, hidden: !!n.hidden }; }) : [],
      lastRun: lastRun,
      sentCount: sentCount,
      settings: settings,
    });
  }

  if (action === "run-now") {
    var r1 = await fetch(GH + "/repos/" + env.GITHUB_REPO + "/actions/workflows/" + env.WORKFLOW_FILE + "/dispatches", {
      method: "POST",
      headers: Object.assign({ "Content-Type": "application/json" }, ghHeaders(env)),
      body: JSON.stringify({ ref: "main", inputs: { dry_run: String(!!data.dryRun) } }),
    });
    return jsonRes({ ok: r1.ok, status: r1.status, body: await r1.text() });
  }

  if (action === "hide" || action === "unhide") {
    var f1 = await ghGetFile(env, "news.json");
    if (!f1.ok) return jsonRes({ error: "อ่าน news.json ไม่สำเร็จ", detail: f1 }, 500);
    var list1 = f1.content;
    var item1 = list1.filter(function (n) { return n.url === data.url; })[0];
    if (!item1) return jsonRes({ error: "ไม่พบข่าวนี้" }, 404);
    item1.hidden = action === "hide";
    var put1 = await ghPutFile(env, "news.json", list1, f1.sha, "admin: " + action + " " + data.url);
    return jsonRes({ ok: put1.ok, detail: put1 });
  }

  if (action === "breaking") {
    var f2 = await ghGetFile(env, "news.json");
    if (!f2.ok) return jsonRes({ error: "อ่าน news.json ไม่สำเร็จ", detail: f2 }, 500);
    var list2 = f2.content;
    var now = Date.now();
    var item2 = {
      id: 0,
      title: data.titleEn || data.titleTh || "Breaking news",
      titleTh: data.titleTh || data.titleEn || "ข่าวด่วน",
      cat: data.cat || "ด่วน",
      date: new Date(now).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
      ts: now,
      img: httpUrl(data.img) || ("https://picsum.photos/seed/" + now + "/800/600"),
      desc: data.descEn || data.descTh || "",
      descTh: data.descTh || data.descEn || "",
      url: httpUrl(data.url) || ("https://wwn-news.pages.dev/#breaking-" + now),
      breaking: true,
    };
    list2.unshift(item2);
    list2.forEach(function (n, i) { n.id = i + 1; });
    var put2 = await ghPutFile(env, "news.json", list2, f2.sha, "admin: add breaking news");
    var lineResult = null;
    if (put2.ok && data.sendLine && env.LINE_CHANNEL_ACCESS_TOKEN) {
      var text = "🚨 ข่าวด่วน\n\n" + item2.titleTh + "\n" + item2.descTh + "\n\nอ่านเพิ่มเติม: " + item2.url;
      var r2 = await fetch("https://api.line.me/v2/bot/message/broadcast", {
        method: "POST",
        headers: { Authorization: "Bearer " + env.LINE_CHANNEL_ACCESS_TOKEN, "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ type: "text", text: text }] }),
      });
      lineResult = { ok: r2.ok, status: r2.status };
    }
    return jsonRes({ ok: put2.ok, detail: put2, lineResult: lineResult });
  }

  if (action === "announcement") {
    var cur = await ghGetFile(env, "announcement.json");
    var payload = { text: data.text || "", show: !!data.show, updatedAt: Date.now() };
    var put3 = await ghPutFile(env, "announcement.json", payload, cur.ok ? cur.sha : null, "admin: update announcement");
    return jsonRes({ ok: put3.ok, detail: put3 });
  }

  if (action === "settings") {
    var curSet = await ghGetFile(env, "settings.json");
    var payloadSet = Object.assign({}, DEFAULT_SETTINGS, curSet.ok ? curSet.content : {}, data.settings || {});
    var putSet = await ghPutFile(env, "settings.json", payloadSet, curSet.ok ? curSet.sha : null, "admin: update settings");
    return jsonRes({ ok: putSet.ok, detail: putSet });
  }

  if (action === "just-get") {
    var jf = await ghGetFile(env, "just-studio.json");
    if (!jf.ok && jf.status !== 404) return jsonRes({ error: "อ่าน just-studio.json ไม่สำเร็จ", detail: jf.body }, 500);
    return jsonRes({ ok: true, just: jf.ok ? jf.content : { tagline: "", partners: [] } });
  }

  if (action === "just-save") {
    var jIn = data.just || {}, jList = Array.isArray(jIn.partners) ? jIn.partners.slice(0, 30) : [];
    var jOut = { tagline: String(jIn.tagline || "").trim().slice(0, 200), partners: [] };
    for (var ji = 0; ji < jList.length; ji++) {
      var jp = jList[ji] || {}, jName = String(jp.name || "").trim().slice(0, 80), jUrl = String(jp.url || "").trim();
      if (!jName) continue;
      if (jUrl && !httpUrl(jUrl)) return jsonRes({ error: "ลิงก์ของ " + jName + " ต้องขึ้นต้นด้วย https://" }, 400);
      jOut.partners.push({ name: jName, url: httpUrl(jUrl), desc: String(jp.desc || "").trim().slice(0, 200) });
    }
    var jCur = await ghGetSha(env, "just-studio.json");
    var jPut = await ghPutFile(env, "just-studio.json", jOut, jCur.ok ? jCur.sha : null, "admin: update Just Studio");
    if (!jPut.ok) return jsonRes({ ok: false, error: "บันทึกไม่สำเร็จ", detail: jPut.body }, 500);
    return jsonRes({ ok: true, just: jOut });
  }

  if (action === "deploy") {
    var path = (data.path || "").trim().replace(/^\/+/, "");
    if (!path) return jsonRes({ error: "ไม่ได้ระบุ path ไฟล์" }, 400);
    if (/(^|\/)\.\.?(\/|$)|[?#%\\]/.test(path)) return jsonRes({ error: "path ไฟล์ไม่ถูกต้อง" }, 400);
    if (typeof data.content !== "string" || !data.content.length) return jsonRes({ error: "ไม่มีเนื้อหาไฟล์ที่จะวาง" }, 400);
    var existing = await ghGetSha(env, path);
    var putRaw = await ghPutRaw(env, path, data.content, existing.ok ? existing.sha : null, data.message || ("admin: deploy " + path));
    if (putRaw.ok && path === "index.html") {
      var vn = await getNextVersionName(env);
      await ghPutRaw(env, "versions/" + vn + ".html", data.content, null, "admin: auto version " + vn);
      var mf = await ghGetFile(env, "versions.json");
      var meta = mf.ok ? mf.content : {};
      meta[vn] = { label: "Deploy " + new Date().toLocaleString("th-TH", { dateStyle: "short", timeStyle: "short" }), note: data.message || "อัปเดตผ่าน Deploy", savedAt: Date.now() };
      await ghPutFile(env, "versions.json", meta, mf.ok ? mf.sha : null, "admin: meta " + vn);
      await setActive(env, vn, "switch");
    }
    return jsonRes({ ok: putRaw.ok, status: putRaw.status, detail: putRaw.body, created: !existing.ok });
  }

  /* ---------- เวอร์ชันหน้าเว็บ ---------- */

  if (action === "versions") {
    var lr = await fetch(cUrl(env, "versions"), { headers: ghHeaders(env) });
    var arr = lr.ok ? await lr.json() : [];
    var files = (Array.isArray(arr) ? arr : [])
      .filter(function (f) { return f.type === "file" && /\.html$/i.test(f.name); })
      .map(function (f) { return { name: f.name.replace(/\.html$/i, ""), size: f.size }; });
    var metaF = await ghGetFile(env, "versions.json");
    var setF = await ghGetFile(env, "settings.json");
    var nextV = await getNextVersionName(env);
    return jsonRes({
      ok: true,
      versions: files,
      meta: metaF.ok ? metaF.content : {},
      active: setF.ok ? (setF.content.activeVersion || "") : "",
      nextName: nextV,
    });
  }

  if (action === "save-version") {
    var sn = data.name ? vName(data.name) : await getNextVersionName(env);
    if (!sn) {
      sn = await getNextVersionName(env);
    }
    var html;
    if (typeof data.content === "string" && data.content.trim()) {
      html = data.content;
    } else {
      var curIdx = await ghGetText(env, "index.html");
      if (!curIdx.ok) return jsonRes({ error: "อ่าน index.html ไม่สำเร็จ", detail: curIdx }, 500);
      html = curIdx.text;
    }
    var vpath = "versions/" + sn + ".html";
    var ex = await ghGetSha(env, vpath);
    var putV = await ghPutRaw(env, vpath, html, ex.ok ? ex.sha : null, "admin: save version " + sn);
    if (!putV.ok) return jsonRes({ ok: false, error: "บันทึกเวอร์ชันไม่สำเร็จ", detail: putV.body }, 500);
    var mf = await ghGetFile(env, "versions.json");
    var meta = mf.ok ? mf.content : {};
    meta[sn] = { label: data.label || sn, note: data.note || "", savedAt: Date.now() };
    await ghPutFile(env, "versions.json", meta, mf.ok ? mf.sha : null, "admin: version info " + sn);
    if (!data.content && !data.backup) await setActive(env, sn);
    return jsonRes({ ok: true, name: sn });
  }

  if (action === "use-version") {
    var un = vName(data.name);
    if (!un) return jsonRes({ error: "ชื่อเวอร์ชันไม่ถูกต้อง" }, 400);
    var src = await ghGetText(env, "versions/" + un + ".html");
    if (!src.ok) return jsonRes({ error: "ไม่พบเวอร์ชันนี้" }, 404);
    var curPage = await ghGetText(env, "index.html");
    if (curPage.ok) {
      var pv = await ghGetSha(env, "versions/_previous.html");
      await ghPutRaw(env, "versions/_previous.html", curPage.text, pv.ok ? pv.sha : null, "admin: backup before switching");
    }
    var putIdx = await ghPutRaw(env, "index.html", src.text, curPage.ok ? curPage.sha : null, "admin: use version " + un);
    if (!putIdx.ok) return jsonRes({ ok: false, error: "เขียน index.html ไม่สำเร็จ", detail: putIdx.body }, 500);
    await setActive(env, un, un === "_previous" ? "restore" : "switch");
    return jsonRes({ ok: true });
  }

  if (action === "get-version") {
    var gn = vName(data.name);
    if (!gn) return jsonRes({ error: "ชื่อเวอร์ชันไม่ถูกต้อง" }, 400);
    var gv = await ghGetText(env, "versions/" + gn + ".html");
    if (!gv.ok) return jsonRes({ error: "ไม่พบเวอร์ชันนี้" }, 404);
    return jsonRes({ ok: true, content: gv.text });
  }

  if (action === "delete-version") {
    var dn = vName(data.name);
    if (!dn) return jsonRes({ error: "ชื่อเวอร์ชันไม่ถูกต้อง" }, 400);
    var sf2 = await ghGetFile(env, "settings.json");
    if (sf2.ok && sf2.content.activeVersion === dn) return jsonRes({ error: "ลบเวอร์ชันที่กำลังใช้อยู่ไม่ได้" }, 400);
    var ds = await ghGetSha(env, "versions/" + dn + ".html");
    if (!ds.ok) return jsonRes({ error: "ไม่พบเวอร์ชันนี้" }, 404);
    var del = await ghDelete(env, "versions/" + dn + ".html", ds.sha, "admin: delete version " + dn);
    if (!del.ok) return jsonRes({ ok: false, error: "ลบไม่สำเร็จ", detail: del.body }, 500);
    var mf2 = await ghGetFile(env, "versions.json");
    if (mf2.ok && mf2.content[dn]) {
      delete mf2.content[dn];
      await ghPutFile(env, "versions.json", mf2.content, mf2.sha, "admin: remove version info " + dn);
    }
    return jsonRes({ ok: true });
  }

  return jsonRes({ error: "ไม่รู้จัก action นี้" }, 400);
}
