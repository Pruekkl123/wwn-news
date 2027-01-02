export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const q = url.searchParams.get('q') || '';
  if (!q) return new Response(JSON.stringify({ text: '' }), { headers: { 'content-type': 'application/json' } });
  try {
    const trUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=th&dt=t&q=${encodeURIComponent(q)}`;
    const res = await fetch(trUrl);
    const data = await res.json();
    const translated = data[0].map(x => x[0]).join('');
    return new Response(JSON.stringify({ text: translated }), { headers: { 'content-type': 'application/json' } });
  } catch (e) {
    return new Response(JSON.stringify({ text: q }), { headers: { 'content-type': 'application/json' } });
  }
}
