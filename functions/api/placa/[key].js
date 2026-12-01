// GET /api/placa/<hash>.jpg — devuelve una placa guardada por /api/historia (para que Instagram la baje).
export async function onRequestGet({ params, env }) {
  const k = String(params.key || '').replace(/\.jpg$/i, '');
  if (!/^[a-f0-9]{32}$/.test(k) || !env.PLACAS) return new Response('No encontrada', { status: 404 });
  let row = null;
  try { row = await env.PLACAS.prepare('SELECT img FROM placas WHERE hash = ?').bind(k).first(); } catch (e) {}
  if (!row || !row.img) return new Response('No encontrada', { status: 404 });
  const b = row.img instanceof ArrayBuffer ? row.img : new Uint8Array(row.img).buffer;
  return new Response(b, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=86400', 'x-robots-tag': 'noindex' } });
}
