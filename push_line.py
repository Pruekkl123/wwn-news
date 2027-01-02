import json
import os
import urllib.request
import urllib.parse
from datetime import datetime, timedelta, timezone

TH_TZ = timezone(timedelta(hours=7))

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

    round_key, round_name = get_current_round()
    
    # กรองข่าวตามรอบปัจจุบัน หรือข่าวที่ยังไม่ได้ส่ง
    # สมมติกรองเอาข่าวในรอบปัจจุบันที่ตั้งค่าไว้
    round_news = [n for n in news_list if not n.get('hidden') and n.get('round') == round_key]
    
    # ถ้าไม่มีข่าวในรอบนี้ ให้เอาข่าวล่าสุด 5 ข่าวแรกแทน
    if not round_news:
        round_news = [n for n in news_list if not n.get('hidden')][:5]

    if not round_news:
        print("No news to push.")
        return

    # สร้างข้อความสรุปส่งเข้า LINE
    date_str = datetime.now(TH_TZ).strftime('%d %b %Y')
    text_parts = [
        f"📰 W.W.N ข่าวรอบโลกประจำวันที่ {date_str}",
        f"📌 {round_name}\n"
    ]

    for idx, n in enumerate(round_news[:6], 1): # จำกัดไม่เกิน 6 ข่าวต่อครั้งเพื่อความยาวที่พอดี
        cat = n.get('cat', 'ข่าวทั่วไป')
        country_display = CAT_FLAGS.get(cat, f"📰 {cat}")
        title = n.get('title', 'ไม่มีหัวข้อ')
        desc = n.get('desc') or n.get('summary') or 'ติดตามรายละเอียดเพิ่มเติม'
        # สรุปเนื้อหาให้สั้นกระชับไม่เกิน 150 ตัวอักษร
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

    # ส่งข้อความผ่าน LINE Messaging API (Broadcast หรือ Multicast ตามสะดวก)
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
