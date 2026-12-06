mkdir -p /tmp/fn2 && cat > /tmp/fn2/fetch_news.py <<'EOF'
import feedparser
import json
import re
import html
import time
import calendar
import hashlib
import urllib.request
from collections import Counter
from datetime import datetime, timedelta

# The Local ครบทั้ง 9 ประเทศ
THE_LOCAL_FEEDS = {
    'Sweden': 'https://feeds.thelocal.com/rss/se',
    'Norway': 'https://feeds.thelocal.com/rss/no',
    'Denmark': 'https://feeds.thelocal.com/rss/dk',
    'Germany': 'https://feeds.thelocal.com/rss/de',
    'France': 'https://feeds.thelocal.com/rss/fr',
    'Italy': 'https://feeds.thelocal.com/rss/it',
    'Spain': 'https://feeds.thelocal.com/rss/es',
    'Switzerland': 'https://feeds.thelocal.com/rss/ch',
    'Austria': 'https://feeds.thelocal.com/rss/at',
}

OUT = "news.json"
PER_FEED = 25          # อ่านข่าวล่าสุดจากแต่ละประเทศสูงสุดกี่ข่าวต่อรอบ
MAX_AGE_DAYS = 14       # เก็บข่าวย้อนหลังกี่วัน (ข่าวเก่ากว่านี้จะถูกลบ)
MAX_NEW_PER_RUN = 250   # เปิดหน้าข่าวใหม่ได้สูงสุดกี่หน้าต่อรอบ (กันรันนานเกินไป ที่เหลือรอบหน้าค่อยทำ)
MIN_PER_DAY = 10        # เป้าหมายข่าวต่อวัน (ใช้เตือนใน log)
BODY_CHARS = 1000       # ความยาวเนื้อข่าวที่ดึงมาแสดง (ย่อหน้าแรกๆ)
UA = {"User-Agent": "Mozilla/5.0 (compatible; WWNNewsBot/1.0)"}
SKIP = ("subscribe", "become a member", "sign up", "cookie", "newsletter", "log in",
        "read also", "read more", "advertisement", "already a member")

# หัวข้อข่าวที่มีคำเหล่านี้จะไม่ถูกเก็บเลย (ทั้งบนเว็บและ LINE) เพราะเป็นข่าวแนวเคล็ดลับ/fun fact ซ้ำๆ
EXCLUDE_TITLE = ("tips", "tip:", "hack", "fun fact", "did you know", "quiz",
                 "word of the day", "expression of the day", "phrase of the day",
                 "saying of the day", "word of the week")


def is_filler(title):
    t = (title or "").lower()
    return any(k in t for k in EXCLUDE_TITLE)


def clean(text, limit=400):
    text = re.sub(r"<[^>]+>", " ", text or "")
    return re.sub(r"\s+", " ", html.unescape(text)).strip()[:limit]


def rss_image(entry):
    for key in ("media_content", "media_thumbnail"):
        for m in getattr(entry, key, None) or []:
            if m.get("url"):
                return m["url"]
    for e in getattr(entry, "enclosures", None) or []:
        if e.get("type", "").startswith("image") and e.get("href"):
            return e["href"]
    blob = " ".join([getattr(entry, "summary", "")] +
                    [c.get("value", "") for c in (getattr(entry, "content", None) or [])])
    m = re.search(r'<img[^>]+src=["\']([^"\']+)', blob)
    return m.group(1) if m else None


def extract_page(page):
    """ดึงรูปปก (og:image) และย่อหน้าแรกๆ ของข่าวจาก HTML"""
    m = (re.search(r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']+)', page)
         or re.search(r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']og:image["\']', page))
    img = html.unescape(m.group(1)) if m else None

    body_html = re.sub(r"<(script|style|noscript|nav|footer|header|aside|form)\b[\s\S]*?</\1>", " ", page, flags=re.I)
    paras, total = [], 0
    for p in re.finditer(r"<p\b[^>]*>([\s\S]*?)</p>", body_html, flags=re.I):
        t = clean(p.group(1), 2000)
        if len(t) < 60 or any(s in t.lower() for s in SKIP):
            continue
        paras.append(t)
        total += len(t)
        if total >= BODY_CHARS:
            break
    body = "\n\n".join(paras)
    if len(body) > BODY_CHARS + 300:  # ตัดที่จบประโยค
        cut = body[:BODY_CHARS + 300]
        body = cut[:cut.rfind(". ") + 1] if ". " in cut else cut
    return img, body


def page_info(url):
    try:
        req = urllib.request.Request(url, headers=UA)
        with urllib.request.urlopen(req, timeout=10) as r:
            page = r.read(600000).decode("utf-8", "ignore")
        return extract_page(page)
    except Exception as e:
        print(f"page error: {e}")
        return None, ""


def item_ts(item):
    if item.get("ts"):
        return item["ts"]
    try:
        return int(datetime.strptime(item.get("date", ""), "%b %d, %Y").timestamp() * 1000)
    except Exception:
        return 0


def main():
    # ข่าวเดิมที่เก็บไว้ (สะสมข้ามรอบ จะได้มีข่าวครบทุกวัน) — ตัดข่าวแนวเคล็ดลับ/fun fact เก่าที่เคยติดมาออกด้วย
    try:
        with open(OUT, encoding="utf-8") as f:
            old = json.load(f)
    except Exception:
        old = []
    cutoff = datetime.now() - timedelta(days=MAX_AGE_DAYS)
    cutoff_ms = int(cutoff.timestamp() * 1000)
    items = {
        i["url"]: i for i in old
        if i.get("url") and item_ts(i) >= cutoff_ms and not is_filler(i.get("title"))
    }
    print(f"เก็บข่าวเดิมไว้ {len(items)} ข่าว")

    new_count = 0
    for category, feed_url in THE_LOCAL_FEEDS.items():
        try:
            feed = feedparser.parse(feed_url)
            if not feed.entries:
                print(f"Warning: no entries for {category} ({feed_url})")
                continue
            added = 0
            for entry in feed.entries[:PER_FEED]:
                link = getattr(entry, "link", "")
                if not link or link in items:
                    continue
                if is_filler(getattr(entry, "title", "")):
                    continue
                if getattr(entry, "published_parsed", None):
                    dt = datetime.fromtimestamp(calendar.timegm(entry.published_parsed))
                else:
                    dt = datetime.now()
                if dt < cutoff:
                    continue
                if new_count >= MAX_NEW_PER_RUN:
                    continue  # เกินโควตารอบนี้ ไว้รอบหน้า
                page_img, body = page_info(link)
                time.sleep(0.3)
                summary = clean(entry.summary) if hasattr(entry, "summary") else clean(entry.title)
                seed = hashlib.md5(link.encode()).hexdigest()[:10]
                items[link] = {
                    "id": 0,
                    "title": clean(entry.title, 300),
                    "cat": category,
                    "date": dt.strftime("%b %d, %Y"),
                    "ts": int(dt.timestamp() * 1000),
                    "img": rss_image(entry) or page_img or f"https://picsum.photos/seed/{seed}/800/600",
                    "desc": body if len(body) > len(summary) else summary,  # เนื้อข่าวแบบละเอียด
                    "summary": summary,
                    "url": link,
                }
                new_count += 1
                added += 1
            print(f"{category}: ข่าวใหม่ {added}")
        except Exception as e:
            print(f"Error fetching {category}: {e}")

    # กันข่าวซ้ำ: The Local มักแปะข่าวเดียวกันซ้ำในหลายประเทศ (หัวข้อเหมือนกันเป๊ะ แค่คนละโดเมน)
    # เก็บไว้แค่ชิ้นที่ใหม่สุด ชิ้นที่เหลือตัดทิ้งไปเลย ไม่ขึ้นทั้งบนเว็บและใน LINE
    seen_titles = {}
    for n in sorted(items.values(), key=item_ts, reverse=True):
        norm = re.sub(r"\s+", " ", (n.get("title") or "").strip().lower())
        if norm and norm in seen_titles:
            del items[n["url"]]
        else:
            seen_titles[norm] = n["url"]

    # กันรูปซ้ำ: ถ้าหลายข่าวใช้รูปเดียวกัน ให้ข่าวที่ใหม่สุดได้รูปจริง ที่เหลือใช้รูปสุ่มแทน
    seen_img = set()
    for n in sorted(items.values(), key=item_ts, reverse=True):
        img = n.get("img")
        if img and not img.startswith("https://picsum.photos/seed/"):
            if img in seen_img:
                seed = hashlib.md5(n["url"].encode()).hexdigest()[:10]
                n["img"] = f"https://picsum.photos/seed/{seed}/800/600"
            else:
                seen_img.add(img)

    result = sorted(items.values(), key=item_ts, reverse=True)
    for i, n in enumerate(result, 1):
        n["id"] = i

    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    per_day = Counter(datetime.fromtimestamp(item_ts(n) / 1000).strftime("%b %d, %Y") for n in result)
    for day in sorted(per_day, key=lambda d: datetime.strptime(d, "%b %d, %Y"), reverse=True):
        mark = "" if per_day[day] >= MIN_PER_DAY else f"  <-- น้อยกว่า {MIN_PER_DAY}"
        print(f"{day}: {per_day[day]} ข่าว{mark}")
    print(f"Successfully generated {len(result)} articles ({new_count} new).")


if __name__ == "__main__":
    main()
EOF
python3 -c "import ast; ast.parse(open('/tmp/fn2/fetch_news.py',encoding='utf-8').read()); print('syntax ok')"

python3 - <<'EOF'
import sys, types, os, json
from datetime import datetime, timedelta
fp = types.ModuleType("feedparser")
class E: pass
def parse(url):
    c = url.split('/')[-1]
    class F: pass
    f = F(); f.entries = []
    titles = [
        f"{c} real news story one",
        f"Top 5 tips for surviving winter in {c}",
        f"{c} fun fact of the day: something interesting",
        f"{c} word of the day: hygge",
        f"{c} real news story two",
        f"Life hacks for expats in {c}",
    ]
    for i, title in enumerate(titles):
        e = E(); e.title = title; e.link = f"https://t.{c}/a{i}"; e.summary = "s"
        e.published_parsed = (datetime.now() - timedelta(hours=i)).timetuple()
        f.entries.append(e)
    return f
fp.parse = parse
sys.modules['feedparser'] = fp
import importlib.util
spec = importlib.util.spec_from_file_location("fn", "/tmp/fn2/fetch_news.py")
fn = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fn)
fn.time.sleep = lambda s: None
fn.page_info = lambda u: (None, "body text")
fn.OUT = "/tmp/fn2/test_news.json"
if os.path.exists(fn.OUT):
    os.remove(fn.OUT)

# สร้างไฟล์เก่าที่มีข่าว filler ติดมาด้วย เพื่อทดสอบว่าถูกตัดออก
old = [
    {"id": 1, "title": "Old real Sweden news", "cat": "Sweden", "date": "Dec 02, 2026",
     "ts": int(datetime.now().timestamp() * 1000), "img": "x", "desc": "d", "url": "https://old/1"},
    {"id": 2, "title": "Top tips for learning Swedish fast", "cat": "Sweden", "date": "Dec 02, 2026",
     "ts": int(datetime.now().timestamp() * 1000), "img": "x", "desc": "d", "url": "https://old/2"},
]
json.dump(old, open(fn.OUT, "w", encoding="utf-8"))

fn.main()
result = json.load(open(fn.OUT, encoding="utf-8"))
titles = [n["title"].lower() for n in result]
print("จำนวนข่าวทั้งหมดหลังกรอง:", len(result))
print("มีข่าว tips หลุดมาไหม:", any("tip" in t or "hack" in t for t in titles))
print("มีข่าว fun fact/word of day หลุดมาไหม:", any("fun fact" in t or "word of the day" in t for t in titles))
print("ข่าวเก่าที่เป็น tips ถูกลบออกจาก news.json เดิมไหม:", not any("learning swedish fast" in t for t in titles))
print("ตัวอย่างหัวข้อที่เหลือ:", titles)
EOF
