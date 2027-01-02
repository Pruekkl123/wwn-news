import json
import os
import urllib.request
import urllib.parse
from datetime import datetime, timedelta, timezone

TH_TZ = timezone(timedelta(hours=7))
RECORD_FILE = 'sent_record.json'

CAT_FLAGS = {
    'Sweden': '🇸🇪 สวีเดน',
    'Norway': '🇳🇴 นอร์เวย์',
    'Denmark': '🇩🇰 เดนมาร์ก',
    'Germany': '🇩🇪 เยอรมนี',
    'France': '🇫🇷 ฝรั่งเศส',
    'Italy': '🇮🇹 อิตาลี',
    'Spain': '🇪🇸 สเปน',
    'Switzerland': '🇨🇭 สวิตเซอร์แลนด์',
    'Austria': '🇦🇹 ออสเตรีย'
}

def get_current_round():
    now = datetime.now(TH_TZ)
    h = now.hour
    if 5 <= h < 12:
        return 'morning', '🌅 รอบเช้า (06:00)'
    elif 12 <= h < 18:
        return 'midday', '☀️ รอบเที่ยง (12:00)'
    else:
        return 'evening', '🌙 รอบเย็น (18:00)'

def load_sent_record(today_str):
    try:
        if os.path.exists(RECORD_FILE):
            with open(RECORD_FILE, 'r', encoding='utf-8') as f:
                data = json.load(f)
                if data.get('date') == today_str:
                    return data.get('sent_countries', [])
    except Exception:
        pass
    return []

def save_sent_record(today_str, sent_countries):
    try:
        data = {
            'date': today_str,
            'sent_countries': sent_countries
        }
        with open(RECORD_FILE, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
    except Exception as e:
        print(f"Error saving sent record: {e}")

def push_line():
    channel_token = os.environ.get('LINE_CHANNEL_ACCESS_TOKEN')
    if not channel_token:
        print("Error: LINE_CHANNEL_ACCESS_TOKEN not found in environment variables.")
        return

    try:
        with open('news.json', 'r', encoding='utf-8') as f:
            news_list = json.load(f)
    except Exception as e:
        print(f"Error reading news.json: {e}")
        return

    now_th = datetime.now(TH_TZ)
    today_str = now_th.strftime('%Y-%m-%d')
    round_key, round_name = get_current_round()

    # โหลดรายชื่อประเทศที่ส่งไปแล้วในวันนี้
    sent_today = load_sent_record(today_str)
    print(f"ประเทศที่ส่งไปแล้ววันนี้: {sent_today}")

    # กรองข่าวที่ไม่ถูกซ่อน และตรงกับรอบปัจจุบัน
    available_news = [n for n in news_list if not n.get('hidden') and n.get('round') == round_key]
    if not available_news:
        available_news = [n for n in news_list if not n.get('hidden')]

    # คัดเลือกข่าวโดยไม่ให้ประเทศซ้ำกันในรอบนี้ และไม่ซ้ำกับรอบก่อนหน้าในวันเดียวกัน
    round_news = []
    round_countries = set()

    for n in available_news:
        cat = n.get('cat', '')
        if cat not in sent_today and cat not in round_countries:
            round_countries.add(cat)
            round_news.append(n)
            if len(round_news) >= 3:  # กำหนดส่งรอบละไม่เกิน 3 ประเทศที่ไม่ซ้ำกัน
                break

    # ถ้าเลือกได้ไม่ครบ (เพราะประเทศหมดแล้ว) ให้ยอมให้วนซ้ำเฉพาะข้ามรอบได้ แต่ภายในรอบห้ามซ้ำ
    if not round_news and available_news:
        for n in available_news:
            cat = n.get('cat', '')
            if cat not in round_countries:
                round_countries.add(cat)
                round_news.append(n)
                if len(round_news) >= 3:
                    break

    if not round_news:
        print("No eligible news to push.")
        return

    # บันทึกประเทศที่กำลังจะส่งในรอบนี้เพิ่มเข้าไปในประวัติของวันนี้
    new_sent_countries = sent_today + list(round_countries)
    save_sent_record(today_str, new_sent_countries)

    # สร้างข้อความส่งเข้า LINE
    date_str = now_th.strftime('%d %b %Y')
    text_parts = [
        f"📰 W.W.N ข่าวรอบโลกประจำวันที่ {date_str}",
        f"📌 {round_name}\n"
    ]

    for idx, n in enumerate(round_news, 1):
        cat = n.get('cat', 'ข่าวทั่วไป')
        country_display = CAT_FLAGS.get(cat, f"📰 {cat}")
        title = n.get('title', 'ไม่มีหัวข้อ')
        desc = n.get('desc') or n.get('summary') or 'ติดตามรายละเอียดเพิ่มเติม'
        summary = (desc[:140] + '...') if len(desc) > 140 else desc
        url = n.get('url', '')

        item_text = (
            f"{idx}. [{country_display}]\n"
            f"🔹 {title}\n"
            f"💡 สรุป: {summary}\n"
            f"🔗 อ่านต่อ: {url}\n"
        )
        text_parts.append(item_text)

    text_parts.append("🌐 อ่านข่าวทั้งหมดได้ที่: https://wwn-news.pages.dev")
    message_text = "\n".join(text_parts)

    url = "https://api.line.me/v2/bot/message/broadcast"
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {channel_token}"
    }
    payload = {
        "messages": [
            {
                "type": "text",
                "text": message_text
            }
        ]
    }

    req = urllib.request.Request(url, data=json.dumps(payload).encode('utf-8'), headers=headers, method='POST')
    try:
        with urllib.request.urlopen(req) as response:
            print(f"Successfully pushed to LINE! Status: {response.status}")
    except Exception as e:
        print(f"Failed to push to LINE: {e}")

if __name__ == "__main__":
    push_line()
