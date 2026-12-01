// POST /api/historia — sube la placa de un resultado a la historia de Instagram de @complejo_ramirezpadelclub.
// La usa el botón "Subir a Instagram" de la app de organizadores (01/12/2026).
// Solo con la clave del Complejo o la de Organización (se verifica contra el Apps Script, igual que el ingreso a la app).
// Cuerpo: la placa en JPEG (binario). Encabezados: X-Clave, y opcionales X-Torneo, X-Categoria, X-Partido.
// La placa se guarda unos días en D1 (binding PLACAS) para que Instagram la baje desde /api/placa/<hash>.jpg.
//
// Configuración en Cloudflare Pages (proyecto ramirezpadelclub → Configuración):
//   Variables y secretos:  IG_TOKEN (secreto: token de la app "Placas Ramirez Padel" de Meta)  ·  IG_USER_ID = 17841459639195738
//   Vinculaciones → Base de datos D1:  PLACAS  (base "placas-instagram")
const URL_API = 'https://script.google.com/macros/s/AKfycby6BVoENl5ojrVDm1smQngTQ73Xwntpqg9V0iIAJrWytFsEYOMr13Fudd9cpvtS3y7l/exec';
const GRAPH = 'https://graph.facebook.com/v23.0/';
const SITIO = 'https://ramirezpadelclub.com.ar';
const SEDES_OK = ['complejo', 'todas'];
const MAX = 1900 * 1024; // D1 guarda hasta 2 MB por fila; una placa 1080x1920 pesa ~0,3-0,8 MB
const DIAS = 7;

const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const espera = ms => new Promise(r => setTimeout(r, ms));
const h = (req, k, n = 60) => decodeURIComponent(req.headers.get(k) || '').slice(0, n);

export async function onRequestPost({ request, env }) {
  if (!env.IG_TOKEN || !env.IG_USER_ID || !env.PLACAS) return json({ ok: false, error: 'config' }, 500);
  const clave = (request.headers.get('x-clave') || '').trim();
  if (clave.length < 4) return json({ ok: false, error: 'clave' }, 403);

  // 1) la imagen: JPEG y no muy grande
  const buf = await request.arrayBuffer();
  const bin = new Uint8Array(buf);
  if (!bin.length || bin.length > MAX || bin[0] !== 0xFF || bin[1] !== 0xD8) return json({ ok: false, error: 'imagen' }, 400);

  // 2) clave: solo Complejo u Organización
  let sede = null;
  try {
    const j = await fetch(URL_API, { method: 'POST', body: JSON.stringify({ accion: 'org_login', clave }) }).then(r => r.json());
    if (!j.ok) return json({ ok: false, error: j.error === 'bloqueado' ? 'bloqueado' : 'clave' }, 403);
    sede = j.sede;
  } catch (e) { return json({ ok: false, error: 'clave_red' }, 502); }
  if (!SEDES_OK.includes(sede)) return json({ ok: false, error: 'sede' }, 403);

  // 3) misma placa dos veces (doble toque, reintento después de que sí salió): no se publica de nuevo
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
  const db = env.PLACAS;
  await db.exec('CREATE TABLE IF NOT EXISTS placas (hash TEXT PRIMARY KEY, img BLOB, media TEXT, creado INTEGER, torneo TEXT, categoria TEXT, partido TEXT, sede TEXT)');
  const prev = await db.prepare('SELECT media FROM placas WHERE hash = ?').bind(hash).first();
  if (prev && prev.media) return json({ ok: true, ya: true, media: prev.media });
  const ahora = Date.now();
  await db.batch([
    db.prepare('DELETE FROM placas WHERE creado < ?').bind(ahora - DIAS * 86400000),
    db.prepare('INSERT OR REPLACE INTO placas (hash, img, media, creado, torneo, categoria, partido, sede) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)')
      .bind(hash, buf, ahora, h(request, 'x-torneo'), h(request, 'x-categoria'), h(request, 'x-partido', 10), sede),
  ]);
  const img = SITIO + '/api/placa/' + hash + '.jpg';

  // 4) Instagram: contenedor de historia → esperar que esté listo → publicar
  const tk = env.IG_TOKEN, ig = env.IG_USER_ID;
  const post = (path, p) => fetch(GRAPH + path, { method: 'POST', body: new URLSearchParams(Object.assign({ access_token: tk }, p)) }).then(r => r.json());
  const err = (o, alt) => (o && o.error && o.error.message || alt || '').slice(0, 200);
  try {
    const c = await post(ig + '/media', { image_url: img, media_type: 'STORIES' });
    if (!c.id) return json({ ok: false, error: 'instagram', detalle: err(c, 'sin contenedor') }, 502);
    let st = '';
    for (let i = 0; i < 12; i++) {
      const s = await fetch(GRAPH + c.id + '?fields=status_code&access_token=' + encodeURIComponent(tk)).then(r => r.json());
      st = s.status_code || '';
      if (st === 'FINISHED' || st === 'ERROR' || st === 'EXPIRED') break;
      await espera(1500);
    }
    if (st !== 'FINISHED') return json({ ok: false, error: 'instagram', detalle: 'estado ' + (st || 'desconocido') }, 502);
    const p = await post(ig + '/media_publish', { creation_id: c.id });
    if (!p.id) return json({ ok: false, error: 'instagram', detalle: err(p, 'sin publicar') }, 502);
    await db.prepare('UPDATE placas SET media = ? WHERE hash = ?').bind(p.id, hash).run();
    return json({ ok: true, media: p.id });
  } catch (e) {
    return json({ ok: false, error: 'instagram_red' }, 502);
  }
}

export const onRequest = () => json({ ok: false, error: 'metodo' }, 405);
