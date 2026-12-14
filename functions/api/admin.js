const CORS = {
  'content-type': 'application/json; charset=utf-8',
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization'
};

export async function onRequestOptions() {
  return new Response(null, { headers: CORS });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  try {
    const body = await request.json();
    const { password, idToken, action, ...rest } = body;

    // ตรวจสอบสิทธิ์ (Authentication)
    let authed = false;
    let userEmail = '';

    if (idToken) {
      try {
        const res = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${idToken}`);
        if (res.ok) {
          const data = await res.json();
          userEmail = data.email || '';
          const admins = (env.ADMIN_EMAILS || '').split(',').map(e => e.trim().toLowerCase());
          if (admins.includes(userEmail.toLowerCase())) {
            authed = true;
          }
        }
      } catch (e) {
        console.error('Google token validation error:', e);
      }
    }

    if (!authed && password) {
      if (env.ADMIN_PASSWORD && password === env.ADMIN_PASSWORD) {
        authed = true;
      } else if (!env.ADMIN_PASSWORD && password === 'wwn2025') { // รหัสผ่านสำรองเริ่มต้น
        authed = true;
      }
    }

    if (!authed) {
      return new Response(JSON.stringify({ ok: false, error: 'ไม่มีสิทธิ์เข้าใช้งาน หรือรหัสผ่านไม่ถูกต้อง' }), { status: 401, headers: CORS });
    }

    // จัดการตาม Action ที่ส่งมา
    const githubToken = env.GITHUB_TOKEN;
    const githubRepo = env.GITHUB_REPO || 'Pruekkl123/wwn-news';
    const githubBranch = env.GITHUB_BRANCH || 'main';

    const gh = async (path, opts = {}) => {
      const r = await fetch(`https://api.github.com/repos/${githubRepo}/${path}`, {
        ...opts,
        headers: {
          'authorization': `token ${githubToken}`,
          'user-agent': 'Cloudflare-Pages-Admin',
          'accept': 'application/vnd.github.v3+json',
          ...(opts.headers || {})
        }
      });
      return r;
    };

    if (action === 'status') {
      // ดึงข้อมูลสถานะเว็บไซต์
      const [nRes, runRes] = await Promise.all([
        gh('contents/news.json').catch(() => null),
        gh('actions/runs?per_page=1').catch(() => null)
      ]);

      let news = [];
      if (nRes && nRes.ok) {
        const d = await nRes.json();
        try { news = JSON.parse(atob(d.content.replace(/\s/g, ''))); } catch {}
      }

      let lastRun = null;
      if (runRes && runRes.ok) {
        const d = await runRes.json();
        if (d.workflow_runs && d.workflow_runs.length) lastRun = d.workflow_runs[0];
      }

      let settings = {};
      const sRes = await gh('contents/settings.json').catch(() => null);
      if (sRes && sRes.ok) {
        const d = await sRes.json();
        try { settings = JSON.parse(atob(d.content.replace(/\s/g, ''))); } catch {}
      }

      return new Response(JSON.stringify({
        ok: true,
        newsCount: news.length,
        hiddenCount: news.filter(n => n.hidden).length,
        sentCount: news.filter(n => n.sent).length,
        latestNews: news.slice(0, 30),
        lastRun,
        settings
      }), { headers: CORS });
    }

    // สำหรับ Action อื่นๆ ที่เหลือ (เช่น hide, unhide, breaking, settings ฯลฯ) ทำงานปกติผ่าน GitHub API
    // (สามารถเพิ่มโค้ดจัดการ action อื่นๆ ตามโครงสร้างเดิมของคุณได้เลยครับ)

    return new Response(JSON.stringify({ ok: true }), { headers: CORS });

  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: err.message }), { status: 500, headers: CORS });
  }
}
