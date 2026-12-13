"""ส่งข่าวเด่น (ภาษาไทย พร้อมเนื้อย่อ) เข้า LINE OA แบบ broadcast ถึงผู้ติดตามทุกคน
env: LINE_CHANNEL_ACCESS_TOKEN (จำเป็น) | DRY_RUN=true = แสดงข้อความเฉยๆ ไม่ส่งจริง | SITE_URL (ไม่บังคับ)
ข่าวที่แปลไทยไม่สำเร็จจะไม่ถูกส่ง และไม่ถูกบันทึกว่าส่งแล้ว (รอบหน้าจะลองใหม่)
"""
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

SITE_URL = os.environ.get("SITE_URL", "https://wwn-news.pages.dev").rstrip("/")
MAX_ITEMS = 5
CANDIDATES = 15
DESC_CHARS = 220
DESC_SRC_CHARS = 400
SENT_FILE = "sent_news.json"
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"}
THAI = re.compile(r"[\u0E00-\u0E7F]")

EXCLUDE = ("word of the day", "expression of the day", "phrase of the day", "saying of the day",
           "word of the week", "fun fact", "did you know", "quiz", "tips", "tip:", "hack")


def has_thai(s):
    return bool(s and THAI.search(s))


def load(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def http_get(url, timeout=15):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "ignore")


def via_proxy(text):
    raw = http_get(SITE_URL + "/api/translate?q=" + urllib.parse.quote(text))
    try:
        j = json.loads(raw)
    except ValueError:
        raise RuntimeError("proxy ตอบกลับไม่ใช่ JSON: " + raw[:120].replace("\n", " "))
    if isinstance(j, str):
        return j
    return j.get("text") or j.get("translated") or j.get("translation") or j.get("result") or ""


def via_google(text):
    url = ("https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=th&dt=t&q="
           + urllib.parse.quote(text))
    j = json.loads(http_get(url))
    return "".join(seg[0] for seg in (j[0] or []) if seg and seg[0])


def translate(text):
    text = (text or "").strip()[:1500]
    if not text:
        return ""
    for attempt in range(3):
        for name, fn in (("proxy", via_proxy), ("google", via_google)):
            try:
                out = fn(text)
                if has_thai(out):
                    return out
                print(f"  [{name}] ได้ผลลัพธ์แต่ไม่ใช่ภาษาไทย: {out[:60]!r}")
            except urllib.error.HTTPError as e:
                print(f"  [{name}] HTTP {e.code}")
            except Exception as e:
                print(f"  [{name}] error: {e}")
            time.sleep(0.5)
        wait = 3 * (attempt + 1)
        print(f"  แปลไม่สำเร็จ รอ {wait} วินาทีแล้วลองใหม่ ({attempt + 1}/3)")
        time.sleep(wait)
    return ""


def snippet(text, limit):
    text = re.sub(r"\s+", " ", (text or "")).strip()
    if len(text) <= limit:
        return text
    cut = text[:limit]
    last_dot = max(cut.rfind("."), cut.rfind(" "))
    end = last_dot + 1 if last_dot > limit * 0.5 else limit
    return cut[:end].rstrip() + "…"


def ensure_thai(item):
    if not has_thai(item.get("titleTh")):
        print(f"แปลหัวข้อ: {item.get('title', '')[:70]}")
        th = translate(item.get("title", ""))
        if not th:
            return False
        item["titleTh"] = th
    if not has_thai(item.get("descTh")):
        src = snippet(item.get("desc") or item.get("summary") or "", DESC_SRC_CHARS)
        if src:
            th = translate(src)
            if th:
                item["descTh"] = th
            else:
                item.pop("descTh", None)
    return True


def round_robin(groups, limit):
    out = []
    while len(out) < limit and any(groups.values()):
        for cat in list(groups):
            if groups[cat] and len(out) < limit:
                out.append(groups[cat].pop(0))
    return out


def main():
    news = load("news.json", [])
    sent = set(load(SENT_FILE, []))

    groups = {}
    for n in news:
        key = n.get("url") or n.get("title")
        if key in sent or n.get("hidden") or n.get("breaking"):
            continue
        if any(k in (n.get("title") or "").lower() for k in EXCLUDE):
            continue
        groups.setdefault(n.get("cat", ""), []).append(n)

    candidates = round_robin(groups, CANDIDATES)
    if not candidates:
        print("ไม่มีข่าวใหม่ที่ยังไม่เคยส่ง ข้ามการส่งรอบนี้")
        return

    picked, failed = [], 0
    for n in candidates:
        if len(picked) >= MAX_ITEMS:
            break
        if ensure_thai(n):
            picked.append(n)
        else:
            failed += 1
            print(f"ข้ามข่าวนี้ (แปลไม่สำเร็จ): {n.get('title', '')[:70]}")

    with open("news.json", "w", encoding="utf-8") as f:
        json.dump(news, f, ensure_ascii=False, indent=2)
    print(f"แปลสำเร็จ {len(picked)} ข่าว, ล้มเหลว {failed} ข่าว (บันทึกคำแปลลง news.json แล้ว)")

    if not picked:
        raise SystemExit("แปลไทยไม่สำเร็จเลยสักข่าว — ยกเลิกการส่งรอบนี้ (ไม่ส่งภาษาอังกฤษ)")

    now = datetime.now(timezone.utc) + timedelta(hours=7)
    rnd = "รอบเช้า" if now.hour < 9 else "รอบเที่ยง" if now.hour < 15 else "รอบเย็น"
    lines = [f"📰 ข่าว{rnd} {now.strftime('%d/%m/%Y')}", ""]
    for i, n in enumerate(picked, 1):
        lines.append(f"{i}. {n['titleTh']}")
        desc = snippet(n.get("descTh", ""), DESC_CHARS)
        if has_thai(desc):
            lines.append(desc)
        if n.get("url"):
            lines.append(n["url"])
        lines.append("")
    lines.append(f"อ่านข่าวทั้งหมด: {SITE_URL}")
    text = "\n".join(lines)[:4900]

    if os.environ.get("DRY_RUN", "").lower() == "true":
        print("[DRY RUN] ข้อความที่จะส่ง:\n" + text)
        return

    token = os.environ.get("LINE_CHANNEL_ACCESS_TOKEN")
    if not token:
        raise SystemExit("ยังไม่ได้ตั้ง LINE_CHANNEL_ACCESS_TOKEN")

    req = urllib.request.Request(
        "https://api.line.me/v2/bot/message/broadcast",
        data=json.dumps({"messages": [{"type": "text", "text": text}]}).encode("utf-8"),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            print("ส่งเข้า LINE OA สำเร็จ:", r.status)
    except urllib.error.HTTPError as e:
        raise SystemExit(f"LINE API error {e.code}: {e.read().decode('utf-8', 'ignore')}")

    sent_list = list(sent) + [n.get("url") or n.get("title") for n in picked]
    with open(SENT_FILE, "w", encoding="utf-8") as f:
        json.dump(sent_list[-300:], f, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
