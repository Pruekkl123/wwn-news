import os
import json
import feedparser
from datetime import datetime

# กำหนดแหล่งข่าวและหมวดหมู่รอบโลก
RSS_FEEDS = {
    "World": "https://news.google.com/rss/topics/CAAqJggKIiBDQkFTRWdvSUwyMHZNRGx1YlY4U0FtVnVHZ0pWVXlnQVAB?hl=th&gl=TH&ceid=TH%3Ath",
    "Business": "https://news.google.com/rss/topics/CAAqJggKIiBDQkFTRWdvSUwyMHZNRGx1YlY4U0FtVnVHZ0pWVXlnQVAB?hl=th&gl=TH&ceid=TH%3Ath",
    "Tech": "https://news.google.com/rss/topics/CAAqJggKIiBDQkPCQiW7_u77AQj5i_u77AQj6NusAQ?hl=th&gl=TH&ceid=TH%3Ath",
    "Science": "https://news.google.com/rss/topics/CAAqJggKIiBDQkFTRWdvSUwyMHZNRGxqTnRLU1ZuUnVPVmhvWVd4cGNHbDBZV3RvZVhNZ1AB?hl=th&gl=TH&ceid=TH%3Ath"
}

def fetch_all_news():
    news_list = []
    seen_titles = set()

    for category, url in RSS_FEEDS.items():
        print(f"กำลังดึงข่าวหมวด: {category}")
        feed = feedparser.parse(url)
        
        for entry in feed.entries[:15]: # ดึงหมวดละ 15 ข่าวล่าสุด
            title = entry.get('title', '').strip()
            link = entry.get('link', '').strip()
            published = entry.get('published', '') or datetime.now().strftime('%Y-%m-%d %H:%M')
            
            if not title or title in seen_titles:
                continue
            seen_titles.add(title)
            
            news_list.append({
                "title": title,
                "url": link,
                "cat": category,
                "date": published[:16],
                "hidden": False,
                "sent": False
            })

    return news_list

if __name__ == "__main__":
    new_news = fetch_all_news()
    print(գดดึงข่าวรอบโลกสำเร็จทั้งหมด {len(new_news)} ข่าว)
    
    # บันทึกลงไฟล์ news.json (หรืออัปเดตตามโครงสร้างเดิมของคุณ)
    with open("news.json", "w", encoding="utf-8") as f:
        json.dump(new_news, f, ensure_ascii=False, indent=2)
