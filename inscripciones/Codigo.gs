/**
 * Inscripciones a torneos — Complejo Ramirez Padel Club
 *
 * Va pegado en Extensiones → Apps Script de una planilla de Google.
 * La planilla tiene dos hojas:
 *   - "Torneos": una fila por torneo + categoría, con cupo, apertura y cierre.
 *   - "Inscripciones": se llena sola con cada pareja, con fecha y hora al segundo.
 *
 * Inscripciones, bajas y cambios de disponibilidad: hasta el martes anterior al torneo, 18 hs.
 * Para dar de baja una pareja: escribí "x" en la columna "baja" de su fila.
 *
 * Resultados: los planilleros cargan los resultados desde ramirezpadelclub.com.ar/organizador
 * con la clave de su sede (hoja "Organizadores", que la página nunca lee).
 * El estado (Adentro / Lista de espera) se recalcula solo.
 */

/** ID de la planilla (lo que va entre /d/ y /edit en su link). Vacío = la planilla donde está pegado el script. */
const SHEET_ID = '';
function libro_() { return SHEET_ID ? SpreadsheetApp.openById(SHEET_ID) : SpreadsheetApp.getActive(); }

const TZ = 'America/Argentina/Buenos_Aires';
const H_TORNEOS = 'Torneos';
const H_INSC = 'Inscripciones';
/** Hojas que carga la organización para "Ver torneo" en la página (opcionales). */
const H_ZONAS = 'Zonas';
const H_PARTIDOS = 'Partidos';
const COLS_Z = ['torneo', 'categoria', 'zona', 'pareja'];
const COLS_P = ['torneo', 'categoria', 'fase', 'dia', 'hora', 'pareja_1', 'pareja_2', 'resultado', 'ganador', 'id', 'sede'];
/** Claves de carga de resultados, una por sede. La página nunca lee esta hoja. */
const H_ORG = 'Organizadores';
const COLS_O = ['sede', 'nombre', 'clave'];
const COLS_T = ['torneo', 'categoria', 'cupo', 'apertura', 'cierre', 'tipo', 'nombre'];
const COLS_I = ['fecha_hora', 'torneo', 'categoria', 'jugador_1', 'jugador_2', 'telefono', 'estado', 'baja', 'disponibilidad', 'email', 'codigo', 'control'];
const WEB = 'https://ramirezpadelclub.com.ar/#torneos';
/** Regla del circuito: al menos dos franjas del sábado, o el viernes completo. */
function dispValida_(disp) { return disp.some((f) => f.indexOf('Viernes') === 0) || disp.filter((f) => f.indexOf('Sábado') === 0).length >= 2; }
const FRANJAS = ['Viernes 14 a 00 hs', 'Sábado mañana 9 a 13 hs', 'Sábado siesta/tarde 13 a 18 hs', 'Sábado noche 18 a 00 hs'];
/** Franjas de los torneos propios del complejo (la página las elige por torneo; la regla es la misma: el viernes o dos del sábado). */
const FRANJAS_COMPLEJO = ['Viernes desde 16 hs', 'Sábado mañana 8:30 a 11:30 hs', 'Sábado desde 16 hs'];
/** Horarios de verano (torneos del 11-13 y 18-20 de diciembre). */
const FRANJAS_VERANO = ['Viernes desde 17 hs', 'Sábado mañana 8:30 a 11:30 hs', 'Sábado desde 17 hs'];
/** Opción extra: la pareja tiene una disponibilidad particular por trabajo y la informa por privado (se marca además de las franjas). */
const DISP_EXTRA = 'Disponibilidad particular por trabajo (la informan por privado)';
const TODAS_FRANJAS = FRANJAS.concat(FRANJAS_COMPLEJO, FRANJAS_VERANO, [DISP_EXTRA]);
/** Franjas con turnos reales (torneos del complejo): cada pareja marca al menos `min` franjas; en cada una elige desde qué turno y, opcional, su último partido.
 *  [nombre, primer turno, último turno, texto si la marca completa] */
const FR_TURNOS = {
  complejo: { min: 3, f: [['Viernes tarde', '16:00', '19:00', 'Viernes tarde 16 a 19 hs'], ['Viernes noche', '20:00', '23:00', 'Viernes noche 20 a 23 hs'], ['Sábado mañana', '8:30', '11:30', 'Sábado mañana 8:30 a 11:30 hs'], ['Sábado tarde', '16:00', '19:00', 'Sábado tarde 16 a 19 hs'], ['Sábado noche', '20:00', '23:00', 'Sábado noche 20 a 23 hs']] },
  verano: { min: 3, f: [['Viernes tarde', '17:00', '19:00', 'Viernes tarde 17 a 19 hs'], ['Viernes noche', '20:00', '23:00', 'Viernes noche 20 a 23 hs'], ['Sábado mañana', '8:30', '11:30', 'Sábado mañana 8:30 a 11:30 hs'], ['Sábado tarde', '17:00', '19:00', 'Sábado tarde 17 a 19 hs'], ['Sábado noche', '20:00', '23:00', 'Sábado noche 20 a 23 hs']] },
};
function minFr_(h) { const a = String(h).split(':'); return Number(a[0]) * 60 + (Number(a[1]) || 0); }
function hhmmFr_(m) { const h = Math.floor(m / 60), mm = m % 60; return h + (mm ? ':' + String(mm).padStart(2, '0') : ''); }
/** Valida la disponibilidad de un torneo con turnos. Devuelve la lista limpia o null si no cumple. */
function dispTurnos_(lista, tipo) {
  const def = FR_TURNOS[tipo]; if (!def || !Array.isArray(lista)) return null;
  const out = [], usadas = {};
  for (const raw of lista) {
    const v = String(raw || '').trim();
    if (v === DISP_EXTRA) { if (!out.includes(v)) out.push(v); continue; }
    let i = def.f.findIndex((f) => f[3] === v);
    if (i < 0) {
      const m = v.match(/^(Viernes tarde|Viernes noche|Sábado mañana|Sábado tarde|Sábado noche) desde (\d{1,2}(?::\d{2})?) hs(?:, último partido (\d{1,2}(?::\d{2})?) hs)?$/);
      if (!m) return null;
      i = def.f.findIndex((f) => f[0] === m[1]); if (i < 0) return null;
      const f = def.f[i], turnos = [];
      for (let t = minFr_(f[1]); t <= minFr_(f[2]); t += 60) turnos.push(hhmmFr_(t));
      if (!turnos.includes(m[2])) return null;
      if (m[3] && (!turnos.includes(m[3]) || minFr_(m[3]) < minFr_(m[2]))) return null;
    }
    if (usadas[i]) return null; usadas[i] = 1; out.push(v);
  }
  return Object.keys(usadas).length >= def.min ? out : null;
}
/** Disponibilidad recibida: con turnos si el torneo los usa; si no, la regla vieja. Devuelve null si no es válida. */
function dispRecibida_(d) {
  if (FR_TURNOS[d.franjas_tipo]) return dispTurnos_(d.disponibilidad, d.franjas_tipo);
  const disp = (Array.isArray(d.disponibilidad) ? d.disponibilidad : []).filter((f) => TODAS_FRANJAS.includes(f));
  return dispValida_(disp) ? disp : null;
}
function dispTexto_(todas) {
  const disp = todas.filter((f) => f !== DISP_EXTRA);
  const completa = (lista) => lista.length === disp.length && lista.every((f) => disp.includes(f));
  const txt = completa(FRANJAS) || completa(FRANJAS_COMPLEJO) || completa(FRANJAS_VERANO) ? 'Completa' : disp.join(' / ');
  return todas.includes(DISP_EXTRA) ? txt + ' + PARTICULAR POR TRABAJO (avisa por privado)' : txt;
}

/** Correr UNA vez a mano: crea las hojas con los torneos de noviembre. */
function setup() {
  const ss = libro_();
  ss.setSpreadsheetTimeZone(TZ);

  let t = ss.getSheetByName(H_TORNEOS) || ss.insertSheet(H_TORNEOS);
  if (t.getLastRow() === 0) {
    t.appendRow(COLS_T);
    const f = (s) => (s ? Utilities.parseDate(s, TZ, 'yyyy-MM-dd HH:mm') : '');
    const filas = [
      ['prueba', 'Prueba Damas', 2, f('2026-10-29 11:30'), ''],
      ['prueba', 'Prueba Caballeros', 2, f('2026-10-29 11:30'), ''],
      ['t-1315nov', 'Damas suma 13', 16, '', f('2026-11-10 18:00')],
      ['t-1315nov', 'Caballeros suma 11', 16, '', f('2026-11-10 18:00')],
      ['master-2022nov', '6° Damas', 12, '', f('2026-11-17 18:00')],
      ['master-2022nov', '5° Damas', 12, '', f('2026-11-17 18:00')],
      ['master-2022nov', '7° Caballeros', 12, '', f('2026-11-17 18:00')],
      ['master-2022nov', 'Suma 8 Caballeros', 12, '', f('2026-11-17 18:00')],
      ['8dam-2022nov', '8° Damas', 16, '', f('2026-11-17 18:00')],
      ['master-2729nov', '7° Damas', 12, '', f('2026-11-24 18:00')],
      ['master-2729nov', 'Suma 9 Damas', 12, '', f('2026-11-24 18:00')],
      ['master-2729nov', '6° Caballeros', 12, '', f('2026-11-24 18:00')],
      ['master-2729nov', '5° Caballeros', 12, '', f('2026-11-24 18:00')],
      ['8cab-2729nov', '8° Caballeros', 16, '', f('2026-11-24 18:00')],
    ];
    t.getRange(2, 1, filas.length, COLS_T.length).setValues(filas);
    t.getRange('D:E').setNumberFormat('dd/mm/yyyy hh:mm');
    t.setFrozenRows(1);
    t.getRange(1, 1, 1, COLS_T.length).setFontWeight('bold').setBackground('#E6F2EB');
    t.autoResizeColumns(1, COLS_T.length);
  }

  let i = ss.getSheetByName(H_INSC) || ss.insertSheet(H_INSC);
  if (i.getLastRow() === 0) {
    i.appendRow(COLS_I);
    i.getRange('A:A').setNumberFormat('dd/mm/yyyy hh:mm:ss');
    i.setFrozenRows(1);
    i.getRange(1, 1, 1, COLS_I.length).setFontWeight('bold').setBackground('#E6F2EB');
  }
  if (SHEET_ID && !ScriptApp.getProjectTriggers().some((x) => x.getHandlerFunction() === 'alEditar')) {
    ScriptApp.newTrigger('alEditar').forSpreadsheet(ss).onEdit().create();
  }
  const hoja1 = ss.getSheetByName('Hoja 1') || ss.getSheetByName('Sheet1');
  if (hoja1 && hoja1.getLastRow() === 0 && ss.getSheets().length > 2) ss.deleteSheet(hoja1);
}

/**
 * Correr a mano (se puede repetir sin problema): crea o completa las hojas para "Ver torneo" y la carga de resultados.
 *   Torneos:  suma las columnas "tipo" (complejo o tour; vacío = complejo) y "nombre" (ej. "Octava etapa", va en la placa).
 *   Zonas:    una fila por pareja → torneo | categoria | zona (A, B, C…) | pareja
 *   Partidos: una fila por partido → torneo | categoria | fase | dia | hora | pareja_1 | pareja_2 | resultado | ganador | id | sede
 *             fase: "Zona A", "Zona B"… en zonas; "16avos", "Octavos", "Cuartos", "Semis" o "Final" en el cuadro.
 *             id: número del partido (el del cronograma). sede: complejo o ruta (vacío = complejo).
 *             En pareja_1 / pareja_2 se puede poner "Ganador 36", "Perdedor 36" (por el id) o "1° Zona A", "2° Zona B", "3° Zona A":
 *             la página los reemplaza sola por los apellidos cuando se juega ese partido o se cierra esa zona.
 *             resultado y ganador los completa la app de organizadores (o a mano: "6-3 6-4", ganador 1 o 2).
 *   Organizadores: una fila por sede → sede | nombre | clave. Se crean claves al azar la primera vez; se pueden cambiar.
 *             La sede "todas" puede cargar cualquier partido (para la organización).
 */
function crearHojasTorneo() {
  const ss = libro_();
  [[H_ZONAS, COLS_Z], [H_PARTIDOS, COLS_P], [H_ORG, COLS_O], [H_TORNEOS, COLS_T]].forEach(([n, cols]) => {
    const sh = ss.getSheetByName(n) || ss.insertSheet(n);
    if (sh.getLastRow() === 0) sh.appendRow(cols);
    const cab = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), cols.length)).getValues()[0];
    cols.forEach((c, k) => { if (cab[k] !== c) sh.getRange(1, k + 1).setValue(c); });
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, cols.length).setFontWeight('bold').setBackground('#E6F2EB');
  });
  ss.getSheetByName(H_PARTIDOS).getRange('E:E').setNumberFormat('@');
  ss.getSheetByName(H_PARTIDOS).getRange('H:H').setNumberFormat('@');
  const org = ss.getSheetByName(H_ORG);
  if (org.getLastRow() < 2) {
    const clave = () => String(Math.floor(100000 + Math.random() * 900000));
    org.getRange(2, 1, 3, 3).setValues([
      ['complejo', 'Ramírez Pádel Club', clave()], ['ruta', 'La Ruta Pádel', clave()],
      ['todas', 'Organización', clave()],
    ]);
    org.getRange('C:C').setNumberFormat('@');
  }
}

/* ---------- utilidades ---------- */

/** Lee una hoja opcional: si no existe devuelve []. */
function leerOpc_(nombre) {
  const sh = libro_().getSheetByName(nombre);
  if (!sh || sh.getLastRow() < 2) return [];
  return leer_(nombre).filas;
}

/** "18:00" aunque la celda venga como hora de Sheets. */
function hora_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'HH:mm');
  return txt_(v, 10);
}

/** Zonas y partidos de una categoría, tal como los muestra la página. */
function fixture_(Z, P, t) {
  const es = (r) => r.torneo === t.torneo && r.categoria === t.categoria;
  const zonas = [];
  Z.filter(es).forEach((r) => {
    const z = txt_(r.zona, 20).toUpperCase(); const p = txt_(r.pareja, 120);
    if (!z || !p) return;
    let g = zonas.find((x) => x.zona === z);
    if (!g) { g = { zona: z, parejas: [] }; zonas.push(g); }
    g.parejas.push(p);
  });
  zonas.sort((a, b) => a.zona.localeCompare(b.zona));
  const partidos = P.filter(es).filter((r) => r.pareja_1 || r.pareja_2 || r.hora).map((r) => ({
    fase: txt_(r.fase, 30), dia: txt_(r.dia, 20), hora: hora_(r.hora),
    p1: txt_(r.pareja_1, 120), p2: txt_(r.pareja_2, 120),
    resultado: txt_(r.resultado, 40), ganador: txt_(r.ganador, 120),
    id: txt_(r.id, 10), sede: txt_(r.sede, 20).toLowerCase() || 'complejo',
  }));
  return { zonas, partidos };
}

function leer_(nombre) {
  const sh = libro_().getSheetByName(nombre);
  const v = sh.getDataRange().getValues();
  const cab = v.shift();
  return { sh, filas: v.map((r, n) => { const o = { _fila: n + 2 }; cab.forEach((c, k) => (o[c] = r[k])); return o; }) };
}

/** Normaliza un nombre: minúsculas, sin tildes, sin signos, palabras ordenadas. */
function norm_(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zñ ]/g, ' ').split(/\s+/).filter(Boolean).sort().join(' ');
}

function limpio_(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().slice(0, 60)
    .toLowerCase().replace(/(^|[\s'-])(\S)/g, (m, a, b) => a + b.toUpperCase());
}

function fecha_(d) { return d instanceof Date ? d : (d ? new Date(d) : null); }

function estadoVentana_(t, ahora) {
  const ap = fecha_(t.apertura), ci = fecha_(t.cierre);
  if (!ap) return 'pronto';
  if (ahora < ap) return 'antes';
  if (ci && ahora > ci) return 'cerrada';
  return 'abierta';
}

/** Recalcula Adentro / Lista de espera / Baja en la hoja de inscripciones. */
function recalcular_() {
  const T = leer_(H_TORNEOS).filas;
  const { sh, filas } = leer_(H_INSC);
  if (!filas.length) return;
  const cupos = {};
  T.forEach((t) => (cupos[t.torneo + '|' + t.categoria] = Number(t.cupo) || 0));
  const usados = {};
  const est = filas.map((r) => {
    if (String(r.baja).trim()) return ['Baja'];
    const k = r.torneo + '|' + r.categoria;
    usados[k] = (usados[k] || 0) + 1;
    const cupo = cupos[k] || 0;
    return [cupo && usados[k] > cupo ? 'Lista de espera' : 'Adentro'];
  });
  sh.getRange(2, COLS_I.indexOf('estado') + 1, est.length, 1).setValues(est);
}

/** Se ejecuta solo cuando alguien edita la planilla a mano (por ejemplo, una baja). */
function alEditar(e) { onEdit(e); }

function onEdit(e) {
  const n = e && e.range && e.range.getSheet().getName();
  if (n === H_INSC || n === H_TORNEOS) { recalcular_(); actualizarListados_(); }
}

/** Agrega a la hoja de inscripciones las columnas nuevas que falten. */
function asegurarColumnas_() {
  const sh = libro_().getSheetByName(H_INSC);
  const cab = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0];
  COLS_I.forEach((c, k) => { if (cab[k] !== c) sh.getRange(1, k + 1).setValue(c).setFontWeight('bold').setBackground('#E6F2EB'); });
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- lo que lee la página ---------- */

function doGet() {
  const ahora = new Date();
  const T = leer_(H_TORNEOS).filas.filter((t) => t.torneo && t.categoria);
  const I = leer_(H_INSC).filas.filter((r) => !String(r.baja).trim());
  const Z = leerOpc_(H_ZONAS), P = leerOpc_(H_PARTIDOS);
  const fmt = (d) => (d ? Utilities.formatDate(fecha_(d), TZ, "yyyy-MM-dd'T'HH:mm:ss") : null);
  const out = T.map((t) => {
    const cupo = Number(t.cupo) || 0;
    const lista = I.filter((r) => r.torneo === t.torneo && r.categoria === t.categoria)
      .map((r, n) => ({
        pareja: r.jugador_1 + ' – ' + r.jugador_2,
        hora: Utilities.formatDate(fecha_(r.fecha_hora), TZ, 'dd/MM HH:mm:ss'),
        espera: cupo > 0 && n >= cupo,
      }));
    return {
      torneo: t.torneo, categoria: t.categoria, cupo,
      tipo: txt_(t.tipo, 20).toLowerCase() === 'tour' ? 'tour' : 'complejo', nombre: txt_(t.nombre, 80),
      apertura: fmt(t.apertura), cierre: fmt(t.cierre),
      estado: estadoVentana_(t, ahora), inscriptos: lista,
      ...fixture_(Z, P, t),
    };
  });
  return json_({ ok: true, ahora: fmt(ahora), categorias: out });
}

/* ---------- lo que manda la página al inscribirse ---------- */

function doPost(e) {
  try {
    return doPost_(e);
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: 'interno', detalle: String(err) });
  }
}

function doPost_(e) {
  let d;
  try { d = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'datos' }); }
  if (d.web) return json_({ ok: true, estado: 'Adentro' }); // campo trampa anti-robots
  if (d.accion === 'baja' || d.accion === 'disponibilidad') return gestionar_(d);
  if (d.accion === 'reenviar') return reenviar_(d);
  if (d.accion === 'org_login') return orgLogin_(d);
  if (d.accion === 'resultado') return guardarResultado_(d);
  if (d.accion === 'sugerencia') return sugerencia_(d);
  if (d.accion === 'cat_ver') return catVer_(d);
  if (d.accion === 'cat_mover') return catMover_(d);
  if (d.accion === 'cat_agregar') return catAgregar_(d);
  if (d.accion === 'cat_revisado') return catRevisado_(d);

  const j1 = limpio_(d.jugador_1), j2 = limpio_(d.jugador_2);
  /* Un WhatsApp por jugador (telefono_1 y telefono_2); la página vieja mandaba uno solo (telefono) */
  const limpiaTel = (x) => String(x || '').replace(/[^\d+]/g, '').slice(0, 20);
  const t1 = limpiaTel(d.telefono_1 || d.telefono), t2 = d.telefono_1 ? limpiaTel(d.telefono_2) : '';
  const tel = t2 ? t1 + ' / ' + t2 : t1;
  const disp = dispRecibida_(d);
  const email = mail_(d.email);
  if (j1.split(' ').length < 2 || j2.split(' ').length < 2 || t1.length < 8 || (d.telefono_1 && t2.length < 8) || !disp || !email) {
    return json_({ ok: false, error: 'datos' });
  }
  if (limite_('insc_min', 40, 60)) return json_({ ok: false, error: 'muchas' });

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ahora = new Date();
    const t = leer_(H_TORNEOS).filas.find((x) => x.torneo === d.torneo && x.categoria === d.categoria);
    if (!t) return json_({ ok: false, error: 'categoria' });
    const v = estadoVentana_(t, ahora);
    if (v !== 'abierta') return json_({ ok: false, error: v });

    const { sh, filas } = leer_(H_INSC);
    const misma = filas.filter((r) => r.torneo === d.torneo && r.categoria === d.categoria && !String(r.baja).trim());
    const n1 = norm_(j1), n2 = norm_(j2);
    if (n1 === n2) return json_({ ok: false, error: 'iguales' });
    const rep = misma.find((r) => [norm_(r.jugador_1), norm_(r.jugador_2)].some((x) => x === n1 || x === n2));
    if (rep) {
      const quien = [norm_(rep.jugador_1), norm_(rep.jugador_2)].includes(n1) ? j1 : j2;
      return json_({ ok: false, error: 'duplicado', jugador: quien });
    }

    const cupo = Number(t.cupo) || 0;
    const ctl = controlCategoria_(d.categoria, j1, j2, [catDecl_(d.cat_1), catDecl_(d.cat_2)]); if (ctl.bloquea) return json_({ ok: false, error: 'cat_listado', mensaje: ctl.bloquea }); const pos = misma.length + 1;
    const estado = cupo && pos > cupo ? 'Lista de espera' : 'Adentro';
    asegurarColumnas_();
    const dispTxt = dispTexto_(disp);
    const codigo = codigo_();
    sh.appendRow([ahora, d.torneo, d.categoria, j1, j2, "'" + tel, estado, '', dispTxt, email, codigo, ctl.marca || '']);
    SpreadsheetApp.flush();
    const hora = Utilities.formatDate(ahora, TZ, 'dd/MM HH:mm:ss');
    const posicion = estado === 'Adentro' ? pos : pos - cupo;
    const enviado = enviar_(email, 'Inscripción confirmada · ' + d.categoria, [
      ['Categoría', d.categoria], ['Pareja', j1 + ' – ' + j2],
      ['Estado', estado === 'Adentro' ? 'Adentro · pareja n.º ' + posicion : 'Lista de espera · lugar ' + posicion],
      ['Registrada', hora + ' hs'], ['Disponibilidad', dispTxt],
    ], codigo, d, t);
    if (ctl.nuevos && ctl.nuevos.length) agregarNuevos_(ctl.nuevos, sh.getLastRow());
    actualizarListados_(d.torneo, d.categoria);
    return json_({ ok: true, estado, posicion, hora, email, enviado, codigo });
  } finally {
    lock.releaseLock();
  }
}

/* ---------- baja o cambio de disponibilidad, hecho por la propia pareja ---------- */

function gestionar_(d) {
  const email = mail_(d.email);
  const cod = String(d.codigo || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!email || cod.length !== 6) return json_({ ok: false, error: 'datos' });
  let disp = [];
  if (d.accion === 'disponibilidad') {
    disp = dispRecibida_(d);
    if (!disp) return json_({ ok: false, error: 'franjas' });
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ahora = new Date();
    const t = leer_(H_TORNEOS).filas.find((x) => x.torneo === d.torneo);
    if (!t) return json_({ ok: false, error: 'categoria' });
    const v = estadoVentana_(t, ahora);
    if (v !== 'abierta') return json_({ ok: false, error: v === 'cerrada' ? 'cerrada_gestion' : v });

    asegurarColumnas_();
    const { sh, filas } = leer_(H_INSC);
    const r = filas.find((x) => x.torneo === d.torneo && !String(x.baja).trim()
      && String(x.email).toLowerCase() === email && String(x.codigo).toUpperCase() === cod);
    if (!r) return json_({ ok: false, error: 'no_encontrado' });

    const cuando = Utilities.formatDate(ahora, TZ, 'dd/MM HH:mm');
    const pareja = r.jugador_1 + ' – ' + r.jugador_2;
    if (d.accion === 'baja') {
      sh.getRange(r._fila, COLS_I.indexOf('baja') + 1).setValue('x (web ' + cuando + ')');
      SpreadsheetApp.flush();
      recalcular_();
      actualizarListados_(r.torneo, r.categoria);
      // Sin email: la baja se confirma en pantalla (ahorra cupo diario de Gmail).
      return json_({ ok: true, accion: 'baja', pareja, categoria: r.categoria });
    }
    const dispTxt = dispTexto_(disp);
    sh.getRange(r._fila, COLS_I.indexOf('disponibilidad') + 1).setValue(dispTxt);
    SpreadsheetApp.flush();
    actualizarListados_(r.torneo, r.categoria);
    // Sin email: el cambio se confirma en pantalla (ahorra cupo diario de Gmail).
    return json_({ ok: true, accion: 'disponibilidad', pareja, categoria: r.categoria, disponibilidad: dispTxt });
  } finally {
    lock.releaseLock();
  }
}

/** Reenvía los códigos de las inscripciones activas de ese email en ese torneo (solo a ese email). */
function reenviar_(d) {
  const email = mail_(d.email);
  if (!email) return json_({ ok: false, error: 'datos' });
  // como mucho un reenvío cada 5 min por mail y 10 por minuto en total (cuida la cuota diaria de mails)
  if (limite_('reenv_' + email, 1, 300) || limite_('reenv_min', 10, 60)) return json_({ ok: true });
  const filas = leer_(H_INSC).filas.filter((x) => x.torneo === d.torneo && !String(x.baja).trim() && String(x.email).toLowerCase() === email);
  const T = leer_(H_TORNEOS).filas.find((x) => x.torneo === d.torneo);
  filas.slice(0, 5).forEach((r) => enviar_(email, 'Tu código de inscripción · ' + r.categoria, [
    ['Categoría', r.categoria], ['Pareja', r.jugador_1 + ' – ' + r.jugador_2], ['Disponibilidad', r.disponibilidad],
  ], r.codigo, d, T));
  return json_({ ok: true }); // no dice si existe o no, para no revelar inscripciones ajenas
}

/* ---------- carga de resultados (app de organizadores) ---------- */

/** Busca la sede de una clave. Corta intentos repetidos con claves equivocadas. */
function orgPorClave_(clave) {
  const c = String(clave || '').replace(/\D/g, '');
  const cache = CacheService.getScriptCache();
  const fallas = Number(cache.get('org_fallas') || 0);
  if (fallas >= 30) return { error: 'bloqueado' };
  const o = c.length >= 4 && leerOpc_(H_ORG).find((r) => String(r.clave).replace(/\D/g, '') === c && r.sede);
  if (!o) { cache.put('org_fallas', String(fallas + 1), 600); return { error: 'clave' }; }
  return { sede: txt_(o.sede, 20).toLowerCase(), nombre: txt_(o.nombre, 60) };
}

function orgLogin_(d) {
  const o = orgPorClave_(d.clave);
  if (o.error) return json_({ ok: false, error: o.error });
  return json_({ ok: true, sede: o.sede, nombre: o.nombre });
}

/** Valida un resultado de pádel: sets 6 con diferencia de 2, 7-5 o 7-6; súper tie-break a 11 con diferencia de 2.
 *  Con normal = true (Máster) el 3° también es un set normal. */
function setsValidos_(sets, normal) {
  if (!Array.isArray(sets) || sets.length < 2 || sets.length > 3) return false;
  const ok = sets.every((s, i) => {
    if (!Array.isArray(s) || s.length !== 2) return false;
    const a = Number(s[0]), b = Number(s[1]);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0) return false;
    const hi = Math.max(a, b), lo = Math.min(a, b);
    if (i < 2 || normal) return (hi === 6 && lo <= 4) || (hi === 7 && (lo === 5 || lo === 6));
    return hi >= 11 && hi - lo >= 2 && (hi === 11 || hi - lo === 2);
  });
  if (!ok) return false;
  const g = (s) => (Number(s[0]) > Number(s[1]) ? 1 : 2);
  const empate = g(sets[0]) !== g(sets[1]);
  return empate ? sets.length === 3 : sets.length === 2;
}

/** Abandono: ab = pareja que abandonó (1 o 2). sets = los sets terminados + cómo iba el set del abandono (sin terminar). */
function setsAbandono_(sets, ab, normal) {
  if (ab !== 1 && ab !== 2) return false;
  if (!Array.isArray(sets) || sets.length < 1 || sets.length > 3) return false;
  const num = (s) => Array.isArray(s) && s.length === 2 && s.every((x) => Number.isInteger(Number(x)) && Number(x) >= 0);
  if (!sets.every(num)) return false;
  const fin = (i, a, b) => {
    const hi = Math.max(a, b), lo = Math.min(a, b);
    if (i < 2 || normal) return (hi === 6 && lo <= 4) || (hi === 7 && (lo === 5 || lo === 6));
    return hi >= 11 && hi - lo >= 2 && (hi === 11 || hi - lo === 2);
  };
  const k = sets.length - 1;
  for (let i = 0; i < k; i++) if (!fin(i, Number(sets[i][0]), Number(sets[i][1]))) return false;
  if (k === 2 && (Number(sets[0][0]) > Number(sets[0][1])) === (Number(sets[1][0]) > Number(sets[1][1]))) return false;
  const a = Number(sets[k][0]), b = Number(sets[k][1]);
  if (fin(k, a, b)) return false;
  return k < 2 || normal ? a <= 6 && b <= 6 : Math.max(a, b) <= 30;
}

/** Guarda (o borra, con sets vacío) el resultado de un partido. Con d.ab (1 o 2) guarda un abandono: "7-5 1-3 AB" y gana la otra pareja. */
function guardarResultado_(d) {
  const o = orgPorClave_(d.clave);
  if (o.error) return json_({ ok: false, error: o.error });
  const wo = Number(d.wo) || 0;
  if (wo && wo !== 1 && wo !== 2) return json_({ ok: false, error: 'sets' });
  /* Walkover: la pareja wo no se presentó → 6-0 6-0 para la otra. */
  if (wo) d.sets = wo === 1 ? [[0, 6], [0, 6]] : [[6, 0], [6, 0]];
  const ab = wo ? 0 : Number(d.ab) || 0;
  const borrar = !ab && !wo && Array.isArray(d.sets) && d.sets.length === 0;
  const normal = /^master-/i.test(String(d.torneo || ''));
  if (ab && !setsAbandono_(d.sets, ab, normal)) return json_({ ok: false, error: 'sets' });
  if (!ab && !borrar && !setsValidos_(d.sets, normal)) return json_({ ok: false, error: 'sets' });
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const { sh, filas } = leer_(H_PARTIDOS);
    const p = filas.find((r) => r.torneo === d.torneo && r.categoria === d.categoria && String(r.id) === String(d.id));
    if (!p) return json_({ ok: false, error: 'partido' });
    const sedeP = txt_(p.sede, 20).toLowerCase() || 'complejo';
    if (o.sede !== 'todas' && o.sede !== sedeP) return json_({ ok: false, error: 'sede' });
    const res = borrar ? '' : d.sets.map((s) => Number(s[0]) + '-' + Number(s[1])).concat(ab ? ['AB'] : wo ? ['WO'] : []).join(' ');
    const gan = borrar ? '' : wo ? 3 - wo : ab ? 3 - ab : (d.sets.filter((s) => Number(s[0]) > Number(s[1])).length > d.sets.length / 2 ? 1 : 2);
    sh.getRange(p._fila, COLS_P.indexOf('resultado') + 1, 1, 2).setValues([[res, gan]]);
    SpreadsheetApp.flush();
    return json_({ ok: true, resultado: res, ganador: gan });
  } finally {
    lock.releaseLock();
  }
}

/* ---------- listados por categoría en la carpeta "Torneo" del Drive ---------- */

/** Torneos (columna "torneo" de la hoja Torneos) que tienen listados en la carpeta. Se suman a medida que salen los flyers. */
const TORNEOS_CON_LISTADO = ['prueba'];
const CARPETA_LISTADOS = 'Torneo';

function carpetaListados_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('carpeta_listados');
  if (id) { try { return DriveApp.getFolderById(id); } catch (err) { /* la borraron o movieron: se busca de nuevo */ } }
  const it = DriveApp.getRootFolder().getFoldersByName(CARPETA_LISTADOS);
  const f = it.hasNext() ? it.next() : DriveApp.getRootFolder().createFolder(CARPETA_LISTADOS);
  props.setProperty('carpeta_listados', f.getId());
  return f;
}

/** Devuelve la planilla de una categoría (la crea en la carpeta si no existe). */
function planillaListado_(torneo, categoria) {
  const props = PropertiesService.getScriptProperties();
  const k = 'listado|' + torneo + '|' + categoria;
  const id = props.getProperty(k);
  if (id) {
    try { const f = DriveApp.getFileById(id); if (!f.isTrashed()) return SpreadsheetApp.openById(id); } catch (err) { /* se crea de nuevo */ }
  }
  const ss = SpreadsheetApp.create(categoria);
  ss.setSpreadsheetTimeZone(TZ);
  DriveApp.getFileById(ss.getId()).moveTo(carpetaListados_());
  const sh = ss.getSheets()[0];
  sh.setName('Listado');
  props.setProperty(k, ss.getId());
  return ss;
}

/** Reescribe el listado de una categoría con las inscripciones de la planilla. */
function actualizarListado_(t, I) {
  const cupo = Number(t.cupo) || 0;
  const filas = I.filter((r) => r.torneo === t.torneo && r.categoria === t.categoria);
  const activas = filas.filter((r) => !String(r.baja).trim());
  const bajas = filas.filter((r) => String(r.baja).trim());
  const hora = (d) => (fecha_(d) ? Utilities.formatDate(fecha_(d), TZ, 'dd/MM HH:mm:ss') : '');
  const datos = activas.map((r, n) => [n + 1, r.jugador_1, r.jugador_2, "'" + String(r.telefono || ''), r.disponibilidad,
    cupo && n >= cupo ? 'Lista de espera' : 'Adentro', hora(r.fecha_hora)])
    .concat(bajas.map((r) => ['', r.jugador_1, r.jugador_2, "'" + String(r.telefono || ''), r.disponibilidad, 'Baja', hora(r.fecha_hora)]));
  const adentro = activas.length > cupo && cupo ? cupo : activas.length;

  const sh = planillaListado_(t.torneo, t.categoria).getSheets()[0];
  sh.clear();
  sh.getRange(1, 1).setValue(t.categoria).setFontSize(14).setFontWeight('bold').setFontColor('#037841');
  sh.getRange(2, 1).setValue('Parejas adentro: ' + adentro + (cupo ? ' de ' + cupo : '') + ' · Lista de espera: ' + Math.max(activas.length - adentro, 0)
    + ' · Actualizado ' + Utilities.formatDate(new Date(), TZ, 'dd/MM HH:mm') + ' hs').setFontColor('#555555');
  const cab = ['N°', 'Jugador 1', 'Jugador 2', 'Teléfono', 'Disponibilidad', 'Estado', 'Inscripción'];
  sh.getRange(4, 1, 1, cab.length).setValues([cab]).setFontWeight('bold').setBackground('#E6F2EB');
  if (datos.length) {
    sh.getRange(5, 1, datos.length, cab.length).setValues(datos);
    datos.forEach((f, n) => {
      if (f[5] === 'Lista de espera') sh.getRange(5 + n, 1, 1, cab.length).setBackground('#FFF4D6');
      if (f[5] === 'Baja') sh.getRange(5 + n, 1, 1, cab.length).setFontColor('#999999').setFontLine('line-through');
    });
  } else {
    sh.getRange(5, 1).setValue('Todavía no hay inscriptos.').setFontColor('#999999');
  }
  sh.setFrozenRows(4);
  sh.autoResizeColumns(2, cab.length - 1);
  sh.setColumnWidth(1, 40);
  sh.getRange(5, 1, Math.max(datos.length, 1), 1).setHorizontalAlignment('center');
}

/** Actualiza los listados de los torneos de TORNEOS_CON_LISTADO (o solo una categoría). Nunca corta una inscripción si falla. */
function actualizarListados_(torneo, categoria) {
  try {
    const T = leer_(H_TORNEOS).filas.filter((t) => t.torneo && t.categoria && TORNEOS_CON_LISTADO.includes(t.torneo)
      && (!torneo || t.torneo === torneo) && (!categoria || t.categoria === categoria));
    if (!T.length) return;
    const I = leer_(H_INSC).filas;
    T.forEach((t) => actualizarListado_(t, I));
  } catch (err) {
    console.error('listados', err);
  }
}

/** Correr a mano para crear (o rehacer) todos los listados. La primera vez pide permiso para usar Drive. */
function crearListados() { actualizarListados_(); }

/* ---------- email ---------- */

function mail_(s) {
  const m = String(s || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(m) && m.length <= 100 ? m : '';
}

function codigo_() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c = '';
  for (let i = 0; i < 6; i++) c += abc[Math.floor(Math.random() * abc.length)];
  return c;
}

/** Límite de pedidos: true si ya se pasó de max en los últimos seg segundos (frena robots y spam de mails). */
function limite_(clave, max, seg) {
  const c = CacheService.getScriptCache();
  const n = Number(c.get(clave) || 0);
  if (n >= max) return true;
  c.put(clave, String(n + 1), seg);
  return false;
}

function txt_(v, n) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n || 200); }

function nombreTorneo_(d) {
  const i = d.torneo_info || {};
  return i.titulo ? txt_(i.titulo, 80) : txt_(d.torneo_nombre || d.torneo, 120);
}

/** Datos del torneo tal como figuran en la tarjeta/flyer de la página. */
function bloqueTorneo_(d, t) {
  const i = d.torneo_info || {};
  const filas = [];
  if (i.fecha) filas.push(['Fecha', txt_(i.fecha, 80).toLowerCase().replace(/^./, (c) => c.toUpperCase())]);
  if (i.lugar) filas.push(['', txt_(i.lugar, 120)]);
  (Array.isArray(i.datos) ? i.datos : []).slice(0, 8).forEach((x) => {
    const s = txt_(x, 240), k = s.indexOf(':');
    filas.push(k > 0 && k < 40 ? [s.slice(0, k), s.slice(k + 1).trim()] : ['', s]);
  });
  if (i.precio) filas.push(['Inscripción', txt_(i.precio, 60)]);
  if (t && t.cierre) {
    const c = fecha_(t.cierre);
    const dia = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'][Number(Utilities.formatDate(c, TZ, 'u')) % 7];
    filas.push(['Cierre de inscripción', dia + ' ' + Utilities.formatDate(c, TZ, "dd/MM 'a las' HH:mm 'hs'")]);
  }
  filas.push(['Disponibilidad horaria', i.franjas ? txt_(i.franjas, 240) : 'Viernes 14 a 00 hs · Sábado mañana 9 a 13 hs · Sábado siesta/tarde 13 a 18 hs · Sábado noche 18 a 00 hs. Domingo: llaves finales.']);
  const flyer = /^https:\/\/(www\.)?ramirezpadelclub\.(pages\.dev|netlify\.app|com\.ar)\/fotos\/torneos\/[\w-]+\.jpg$/.test(String(i.flyer || '')) ? i.flyer : '';
  return { filas, flyer };
}

function esc_(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Manda el correo. Si falla (por ejemplo, cupo diario de Gmail), la inscripción igual queda hecha. */
function enviar_(to, asunto, filas, codigo, d, t) {
  try {
    const tabla = (fs) => '<table style="border-collapse:collapse;font-size:15px;width:100%">' + fs.map((f) =>
      '<tr><td style="padding:7px 12px 7px 0;color:#4D6357;vertical-align:top;white-space:nowrap">' + esc_(f[0]) +
      '</td><td style="padding:7px 0;font-weight:700;color:#10231A">' + esc_(f[1]) + '</td></tr>').join('') + '</table>';
    const tor = d ? bloqueTorneo_(d, t) : { filas: [], flyer: '' };
    const cod = codigo ?
      '<div style="margin:22px 0 0;padding:18px;border:2px dashed #037841;border-radius:14px;background:#F6F8F5">' +
      '<p style="margin:0 0 8px;color:#10231A;font-weight:700">Tu código de 6 caracteres</p>' +
      '<p style="font:700 32px/1 monospace;letter-spacing:8px;color:#037841;margin:0 0 10px">' + esc_(codigo) + '</p>' +
      '<p style="margin:0;color:#4D6357;font-size:14px;line-height:1.5">Este código <b>solo lo vas a necesitar si tienen que darse de baja del torneo o cambiar la disponibilidad horaria</b>. ' +
      'Se hace desde la página, en el botón <b>“Baja o cambiar horarios”</b> del torneo, poniendo este email y el código. ' +
      'Se puede hasta el martes anterior al torneo a las 18 hs. No lo compartas: con este código cualquiera podría dar de baja a la pareja.</p></div>' : '';
    const html = '<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;border:1px solid #D5E3DA;border-radius:16px;overflow:hidden">' +
      '<div style="background:#024A29;color:#fff;padding:18px 22px;font:700 18px Arial">Complejo Ramirez Padel Club</div>' +
      '<div style="padding:22px"><h2 style="margin:0 0 6px;color:#024A29;font-size:22px">' + esc_(asunto.split(' · ')[0]) + '</h2>' +
      (d ? '<p style="margin:0 0 16px;color:#4D6357;font-size:15px">' + esc_(nombreTorneo_(d)) + '</p>' : '') +
      '<h3 style="margin:18px 0 6px;font-size:16px;color:#037841">Tu inscripción</h3>' + tabla(filas) + cod +
      // Los datos del torneo (fecha, lugar, precio, horarios) ya están en el flyer: no se repiten en texto.
      (tor.flyer ? '<p style="margin:18px 0 0;text-align:center"><img src="' + tor.flyer + '" alt="Flyer del torneo" style="width:100%;max-width:360px;border-radius:12px"></p>' : '') +
      '<p style="margin:22px 0 0"><a href="' + WEB + '" style="background:#037841;color:#fff;padding:11px 18px;border-radius:999px;text-decoration:none;font-weight:700">Ver torneos en la página</a></p>' +
      '<p style="margin:18px 0 0;color:#4D6357;font-size:13px">Cualquier consulta, escribinos por WhatsApp al complejo.</p>' +
      '</div></div>';
    MailApp.sendEmail({ to: to, subject: asunto + ' · ' + nombreTorneo_(d || {}), htmlBody: html, name: 'Complejo Ramirez Padel Club' });
    return true;
  } catch (err) {
    console.error(err);
    return false;
  }
}

/** Correr una vez a mano después de actualizar el código: pide el permiso para mandar emails. */
function autorizarEmail() {
  Logger.log('Emails disponibles hoy: ' + MailApp.getRemainingDailyQuota());
}

/* ---------- Sugerencias desde la página (pestaña "Sugerencias") ---------- */
const H_SUG = 'Sugerencias';
function sugerencia_(d) {
  const texto = String(d.texto || '').replace(/\s+/g, ' ').trim().slice(0, 1000);
  const nombre = String(d.nombre || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (texto.length < 5) return json_({ ok: false, error: 'datos' });
  const cache = CacheService.getScriptCache();
  const n = Number(cache.get('sug_min') || 0);
  if (n > 30) return json_({ ok: false, error: 'muchas' });
  cache.put('sug_min', String(n + 1), 60);
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = libro_();
    let sh = ss.getSheetByName(H_SUG);
    if (!sh) {
      sh = ss.insertSheet(H_SUG);
      sh.appendRow(['fecha_hora', 'nombre', 'sugerencia', 'leida']);
      sh.setFrozenRows(1);
      sh.getRange('1:1').setFontWeight('bold');
      sh.setColumnWidth(1, 140); sh.setColumnWidth(2, 160); sh.setColumnWidth(3, 600);
      sh.getRange('C:C').setWrap(true);
    }
    // el texto va como texto (si empieza con = + - @ no se toma como fórmula)
    const seguro = (t) => (/^[=+\-@]/.test(t) ? "'" + t : t);
    sh.appendRow([new Date(), seguro(nombre) || 'Anónimo', seguro(texto), '']);
    sh.getRange(sh.getLastRow(), 1).setNumberFormat('dd/MM/yyyy HH:mm');
  } finally {
    lock.releaseLock();
  }
  return json_({ ok: true });
}

/* ---------- Control de categoría (planilla LISTADO POR CATEGORÍA) ----------
   Categoría simple (ej. "8° Caballeros", "Mixto 8va"): cada jugador tiene que ser de esa categoría o de una más baja (puede subir, no bajar).
   Suma (ej. "Damas +13", "Suma 9 Damas"): la suma de las dos categorías tiene que dar ese número o más.
   Mujeres en categorías de caballeros: su categoría cuenta 2 más (una 6ª de damas juega como 8ª).
   Damas: un jugador que figura en caballeros no se puede anotar. Mixto (ej. Mixto 8va): una dama y un caballero, los dos de esa categoría exacta.
   Si no cumple: no deja inscribir. Si un jugador no figura en el listado: deja inscribir y lo marca en la columna "control". */
const LISTADO_ID = '1yipGD_RIFxDADvHwo6_PXbWgfJjjQCQDaHqNNKL-y9w';
function listadoCat_() {
  const cache = CacheService.getScriptCache();
  const c = cache.get('listado_cat');
  if (c) return JSON.parse(c);
  const ss = SpreadsheetApp.openById(LISTADO_ID);
  const out = {};
  ['DAMAS', 'CABALLEROS'].forEach((hoja) => {
    const sh = ss.getSheetByName(hoja);
    const m = {};
    if (sh) {
      const v = sh.getDataRange().getValues();
      const cab = v[0] || [];
      cab.forEach((h, j) => {
        const num = parseInt(String(h), 10);
        if (!num) return;
        for (let i = 1; i < v.length; i++) {
          const nm = norm_(v[i][j]);
          if (nm) m[nm] = num;
        }
      });
    }
    out[hoja] = m;
  });
  try { cache.put('listado_cat', JSON.stringify(out), 300); } catch (e) {}
  return out;
}
/* nombre simplificado para tolerar diferencias de escritura (Erlich/Ehrlich, Melisa/Melissa, Thomas/Tomás, Schönhals/Schonals) */
function simp_(s) {
  return norm_(s).split(' ').map((w) => w.replace(/th/g, 't').replace(/h/g, '').replace(/y/g, 'i').replace(/z/g, 's')
    .replace(/v/g, 'b').replace(/ck/g, 'k').replace(/(.)\1+/g, '$1')).filter(Boolean).sort().join(' ');
}
/* busca un jugador en una hoja del listado: igual, parecido o con un segundo nombre de más */
function buscarCat_(L, hoja, nombre) {
  const m = L[hoja] || {};
  const k = norm_(nombre);
  if (m[k]) return m[k];
  const idx = L['_s_' + hoja] || (L['_s_' + hoja] = (() => {
    const o = {}; const dup = {};
    Object.keys(m).forEach((x) => { const sx = simp_(x); if (o[sx] && o[sx] !== m[x]) dup[sx] = 1; o[sx] = m[x]; });
    Object.keys(dup).forEach((x) => delete o[x]);
    return o;
  })());
  const sk = simp_(nombre);
  if (idx[sk]) return idx[sk];
  const tk = sk.split(' ');
  if (tk.length > 2) {
    const cand = Object.keys(idx).filter((x) => { const t = x.split(' '); return t.length >= 2 && t.every((w) => tk.includes(w)); });
    const cats = [...new Set(cand.map((x) => idx[x]))];
    if (cand.length && cats.length === 1) return cats[0];
  }
  return null;
}
function reglaCat_(categoria) {
  const c = norm_(categoria);
  const genero = /\bmixto\b/.test(c) ? 'mixto' : /\bdamas?\b/.test(c) ? 'damas' : /\bcaballeros?\b/.test(c) ? 'caballeros' : '';
  const txt = String(categoria);
  let m = txt.match(/\+\s*(\d+)/) || txt.match(/suma\s*(\d+)/i);
  if (m) return { genero, suma: Number(m[1]) };
  m = txt.match(/(\d+)\s*(?:°|º|ª|va|ma|ta|ra|da|a\b)/i) || txt.match(/(\d+)/);
  if (m) return { genero, cat: Number(m[1]) };
  return null;
}
/** Categoría que declara cada jugador al inscribirse: "D7" = 7ª Damas, "C8" = 8ª Caballeros. */
function catDecl_(v) { const m = String(v || '').match(/^([DC])([1-8])$/); return m ? { hoja: m[1] === 'D' ? 'DAMAS' : 'CABALLEROS', cat: Number(m[2]) } : null; }
function catNombre_(x) { return x.cat + 'ª ' + (x.hoja === 'DAMAS' ? 'Damas' : 'Caballeros'); }
/** Jugadores nuevos (no figuraban en el listado): se suman al LISTADO POR CATEGORÍA con la categoría que declararon y queda el aviso en "control".
 *  Nunca corta la inscripción: si no se puede agregar, el aviso lo dice. */
function agregarNuevos_(nuevos, fila) {
  const malos = [];
  try {
    nuevos.forEach((x) => {
      try {
        const sh = catHoja_(x.hoja);
        const nombre = txt_(x.j, 60).toLocaleUpperCase('es');
        const cols = catCols_(sh);
        const k = catClave_(nombre);
        if (cols.some((c) => c.jug.some((n) => catClave_(n) === k))) return;
        const dest = cols.find((c) => c.cat === x.cat);
        if (!dest) { malos.push(x.j); return; }
        catInsertar_(sh, dest, nombre);
      } catch (e) { console.error(e); malos.push(x.j); }
    });
    CacheService.getScriptCache().remove('listado_cat');
  } catch (e) { console.error(e); }
  if (malos.length) {
    try {
      const sh = libro_().getSheetByName(H_INSC);
      const col = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map((x) => String(x).trim()).indexOf('control') + 1;
      const c = sh.getRange(fila, col); c.setValue(String(c.getValue()) + ' (no se pudo agregar al listado: ' + malos.join(', ') + ')');
    } catch (e) { console.error(e); }
  }
}
function controlCategoria_(categoria, j1, j2, decl) {
  try {
    const r = reglaCat_(categoria);
    if (!r || !r.genero) return {};
    const L = listadoCat_();
    /* Jugadores que no figuran en el listado: se controlan con la categoría que declararon y quedan como nuevos */
    const nuevos = [];
    [j1, j2].forEach((j, i) => {
      const dc = (decl || [])[i];
      if (!dc || buscarCat_(L, 'DAMAS', j) || buscarCat_(L, 'CABALLEROS', j)) return;
      nuevos.push({ j, hoja: dc.hoja, cat: dc.cat });
    });
    if (nuevos.length) {
      nuevos.forEach((x) => { L[x.hoja][norm_(x.j)] = x.cat; });
      delete L._s_DAMAS; delete L._s_CABALLEROS;
    }
    const res = controlCategoriaL_(r, L, categoria, j1, j2);
    if (res.bloquea && nuevos.length) res.bloquea = res.bloquea.replace('según el listado de categorías,', 'según el listado de categorías y la categoría que eligieron,').replace(' en el listado de categorías.', ' (por la categoría que eligieron).');
    if (res.bloquea || !nuevos.length) return res;
    const aviso = 'NUEVO en el listado: ' + nuevos.map((x) => x.j + ' (' + catNombre_(x) + ', lo eligió al inscribirse)').join(', ') + '. Revisar categoría';
    return { marca: res.marca ? res.marca + ' · ' + aviso : aviso, nuevos };
  } catch (e) {
    console.error(e);
    return { marca: 'Consultar: no se pudo revisar la categoría' };
  }
}
function controlCategoriaL_(r, L, categoria, j1, j2) {
  try {
    const otra = ' Elegí la categoría que corresponde o buscá el torneo de tu categoría.';
    /* Damas: si un jugador figura en el listado de caballeros, no se puede anotar */
    if (r.genero === 'damas') {
      const varones = [j1, j2].filter((j) => !buscarCat_(L, 'DAMAS', j) && buscarCat_(L, 'CABALLEROS', j));
      if (varones.length) return { bloquea: 'Te estás anotando en una categoría que no corresponde: ' + categoria + ' es de damas y ' + varones.join(' y ') + (varones.length > 1 ? ' figuran' : ' figura') + ' como caballero' + (varones.length > 1 ? 's' : '') + ' en el listado de categorías.' + otra };
    }
    /* Mixto: sí o sí una dama y un caballero, los dos de la categoría exacta (Mixto 8va: una 8ª dama y un 8° caballero) */
    if (r.genero === 'mixto' && r.cat) {
      const ps = [j1, j2].map((j) => {
        const c = buscarCat_(L, 'CABALLEROS', j), d = buscarCat_(L, 'DAMAS', j);
        return { j, c, d };
      });
      const conocidos = ps.filter((p) => p.c || p.d);
      const malCat = conocidos.filter((p) => (p.c || p.d) !== r.cat);
      if (malCat.length) return { bloquea: 'Te estás anotando en una categoría que no corresponde: ' + categoria + ' es solo para ' + r.cat + 'ª (una dama y un caballero de ' + r.cat + 'ª), y según el listado de categorías ' + malCat.map((p) => p.j + ' es ' + (p.c || p.d) + 'ª de ' + (p.c ? 'caballeros' : 'damas')).join(' y ') + '.' + otra };
      if (conocidos.length === 2) {
        const damas = ps.filter((p) => p.d && !p.c).length, cabs = ps.filter((p) => p.c && !p.d).length;
        if (damas === 2 || cabs === 2) return { bloquea: 'Te estás anotando en una categoría que no corresponde: ' + categoria + ' es una pareja mixta (una dama y un caballero) y los dos figuran como ' + (damas === 2 ? 'damas' : 'caballeros') + ' en el listado de categorías.' + otra };
        return {};
      }
      const faltanM = ps.filter((p) => !p.c && !p.d).map((p) => p.j);
      return { marca: 'Consultar: no figura en el listado: ' + faltanM.join(', ') };
    }
    const faltan = [], datos = [];
    [j1, j2].forEach((j) => {
      let cat = null, esDama = false;
      if (r.genero === 'damas') { cat = buscarCat_(L, 'DAMAS', j); esDama = true; }
      else {
        cat = buscarCat_(L, 'CABALLEROS', j);
        if (!cat) { cat = buscarCat_(L, 'DAMAS', j); esDama = !!cat; }
      }
      if (!cat) { faltan.push(j); return; }
      const ef = (esDama && r.genero !== 'damas') ? cat + 2 : cat;
      datos.push({ j, cat, ef, esDama });
    });
    const cuenta = (x) => x.cat + 'ª' + (x.esDama && r.genero !== 'damas' ? ' de damas (juega como ' + x.ef + 'ª)' : '');
    const pie = ' Si creés que es un error, escribí a alguno de los números que figuran en el flyer.';
    if (r.suma) {
      if (!faltan.length) {
        const s = datos[0].ef + datos[1].ef;
        if (s < r.suma) return { bloquea: 'No se pueden inscribir en ' + categoria + ': según el listado de categorías, ' + datos[0].j + ' es ' + cuenta(datos[0]) + ' y ' + datos[1].j + ' es ' + cuenta(datos[1]) + '; suman ' + s + ' y la categoría pide ' + r.suma + ' o más.' + pie };
      }
    } else {
      const mal = datos.filter((x) => x.ef < r.cat);
      if (mal.length) return { bloquea: 'No se pueden inscribir en ' + categoria + ': según el listado de categorías, ' + mal.map((x) => x.j + ' es ' + cuenta(x)).join(' y ') + ', y no puede bajar a esta categoría.' + pie };
    }
    return faltan.length ? { marca: 'Consultar: no figura en el listado: ' + faltan.join(', ') } : {};
  } catch (e) {
    console.error(e);
    return { marca: 'Consultar: no se pudo revisar la categoría' };
  }
}


/* ===== Categorías desde la app de organizadores (solo con la clave de Organización) =====
   Subir / bajar un jugador de categoría y agregar jugadores nuevos al LISTADO POR CATEGORÍA.
   Mantiene el orden alfabético de cada columna y, al agregar, borra los avisos "Consultar: no figura en el listado"
   de Inscripciones que quedan resueltos. La página (sección Categorías) lo muestra sola. */
function catAuth_(d) {
  const o = orgPorClave_(d.clave);
  if (o.error) return o;
  if (o.sede !== 'todas') return { error: 'permiso' };
  return o;
}
function catClave_(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim(); }
function catHoja_(hoja) {
  const h = String(hoja || '').toUpperCase();
  if (h !== 'DAMAS' && h !== 'CABALLEROS') return null;
  return SpreadsheetApp.openById(LISTADO_ID).getSheetByName(h);
}
/* Columnas de categorías de una hoja: [{j (0 base), cat, jug: [nombres]}] */
function catCols_(sh) {
  const v = sh.getDataRange().getValues();
  const cab = v[0] || [];
  const cols = [];
  cab.forEach((h, j) => {
    const cat = parseInt(String(h), 10);
    if (!cat) return;
    const jug = [];
    for (let i = 1; i < v.length; i++) { const n = String(v[i][j] || '').trim(); if (n) jug.push(n); }
    cols.push({ j, cat, jug });
  });
  return cols;
}
function catAvisos_() {
  const sh = libro_().getSheetByName(H_INSC);
  if (!sh) return [];
  const v = sh.getDataRange().getValues();
  const H = v[0].map((x) => String(x).trim());
  const ix = (k) => H.indexOf(k);
  const out = [];
  for (let i = 1; i < v.length; i++) {
    const ctl = String(v[i][ix('control')] || '');
    const m = ctl.match(/^Consultar: no figura en el listado: (.+?)(?: · NUEVO en el listado: .*)?$/);
    if (!m || String(v[i][ix('estado')]) === 'Baja' || String(v[i][ix('baja')] || '').trim()) continue;
    out.push({ fila: i + 1, torneo: String(v[i][ix('torneo')]), categoria: String(v[i][ix('categoria')]),
      pareja: String(v[i][ix('jugador_1')]) + ' – ' + String(v[i][ix('jugador_2')]), faltan: m[1].split(/\s*,\s*/).filter(Boolean) });
  }
  return out;
}
function catVer_(d) {
  const o = catAuth_(d);
  if (o.error) return json_({ ok: false, error: o.error });
  const out = { ok: true, avisos: catAvisos_(), nuevos: catNuevos_() };
  ['DAMAS', 'CABALLEROS'].forEach((h) => { const sh = catHoja_(h); out[h] = sh ? catCols_(sh).map((c) => ({ cat: c.cat, jug: c.jug })) : []; });
  return json_(out);
}
function catInsertar_(sh, col, nombre) {
  const k = catClave_(nombre);
  let i = col.jug.findIndex((x) => catClave_(x).localeCompare(k, 'es') > 0);
  if (i < 0) i = col.jug.length;
  const largo = Math.max.apply(null, catCols_(sh).map((c) => c.jug.length));
  if (sh.getMaxRows() < largo + 5) sh.insertRowsAfter(sh.getMaxRows(), 20);
  const r = sh.getRange(i + 2, col.j + 1);
  r.insertCells(SpreadsheetApp.Dimension.ROWS);
  sh.getRange(i + 2, col.j + 1).setValue(nombre);
}
function catMover_(d) {
  const o = catAuth_(d);
  if (o.error) return json_({ ok: false, error: o.error });
  const sh = catHoja_(d.hoja);
  const a = parseInt(d.a, 10);
  if (!sh || !a) return json_({ ok: false, error: 'datos' });
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const cols = catCols_(sh);
    const k = catClave_(d.nombre);
    const de = cols.find((c) => c.jug.some((x) => catClave_(x) === k));
    const dest = cols.find((c) => c.cat === a);
    if (!de) return json_({ ok: false, error: 'no_esta' });
    if (!dest) return json_({ ok: false, error: 'sin_categoria' });
    if (de.cat === a) return json_({ ok: true, nombre: d.nombre, de: de.cat, a });
    const nombre = de.jug.find((x) => catClave_(x) === k);
    const fila = de.jug.findIndex((x) => catClave_(x) === k) + 2;
    sh.getRange(fila, de.j + 1).deleteCells(SpreadsheetApp.Dimension.ROWS);
    catInsertar_(sh, catCols_(sh).find((c) => c.cat === a), nombre);
    CacheService.getScriptCache().remove('listado_cat');
    return json_({ ok: true, nombre, de: de.cat, a });
  } finally { lock.releaseLock(); }
}
function catAgregar_(d) {
  const o = catAuth_(d);
  if (o.error) return json_({ ok: false, error: o.error });
  const sh = catHoja_(d.hoja);
  const cat = parseInt(d.cat, 10);
  const nombre = txt_(d.nombre, 60).toLocaleUpperCase('es');
  if (!sh || !cat || nombre.split(' ').length < 2) return json_({ ok: false, error: 'datos' });
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const cols = catCols_(sh);
    const k = catClave_(nombre);
    const ya = cols.find((c) => c.jug.some((x) => catClave_(x) === k));
    if (ya) return json_({ ok: false, error: 'ya_esta', cat: ya.cat });
    const dest = cols.find((c) => c.cat === cat);
    if (!dest) return json_({ ok: false, error: 'sin_categoria' });
    catInsertar_(sh, dest, nombre);
    CacheService.getScriptCache().remove('listado_cat');
    return json_({ ok: true, nombre, cat, resueltos: catLimpiarAvisos_() });
  } finally { lock.releaseLock(); }
}
/* Jugadores nuevos que se agregaron solos al inscribirse (aviso "NUEVO en el listado" en control), para revisar su categoría */
const RE_NUEVO = /NUEVO en el listado: (.+?)\. Revisar categoría/;
function catNuevos_() {
  const sh = libro_().getSheetByName(H_INSC);
  if (!sh) return [];
  const v = sh.getDataRange().getValues();
  const H = v[0].map((x) => String(x).trim());
  const ix = (k) => H.indexOf(k);
  const out = [];
  for (let i = 1; i < v.length; i++) {
    const m = String(v[i][ix('control')] || '').match(RE_NUEVO);
    if (!m || String(v[i][ix('estado')]) === 'Baja' || String(v[i][ix('baja')] || '').trim()) continue;
    const jug = [];
    m[1].replace(/([^,(]+?) \((\d)ª (Damas|Caballeros), lo eligió al inscribirse\)/g, (_, n, c, h) => { jug.push({ n: n.trim(), cat: Number(c), hoja: h.toUpperCase() }); return ''; });
    out.push({ fila: i + 1, torneo: String(v[i][ix('torneo')]), categoria: String(v[i][ix('categoria')]),
      pareja: String(v[i][ix('jugador_1')]) + ' – ' + String(v[i][ix('jugador_2')]), jug });
  }
  return out;
}
/* Da por revisado el aviso NUEVO de una inscripción (lo borra de la columna control; deja cualquier otro aviso) */
function catRevisado_(d) {
  const o = catAuth_(d);
  if (o.error) return json_({ ok: false, error: o.error });
  const fila = parseInt(d.fila, 10);
  if (!fila || fila < 2) return json_({ ok: false, error: 'datos' });
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const sh = libro_().getSheetByName(H_INSC);
    const H = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map((x) => String(x).trim());
    const fil = sh.getRange(fila, 1, 1, H.length).getValues()[0];
    const pareja = String(fil[H.indexOf('jugador_1')]) + ' – ' + String(fil[H.indexOf('jugador_2')]);
    const ctl = String(fil[H.indexOf('control')] || '');
    if (!RE_NUEVO.test(ctl) || (d.pareja && d.pareja !== pareja)) return json_({ ok: false, error: 'cambio' });
    const resto = ctl.replace(/(?: · )?NUEVO en el listado: .+?\. Revisar categoría/, '').trim();
    sh.getRange(fila, H.indexOf('control') + 1).setValue(resto);
    return json_({ ok: true });
  } finally { lock.releaseLock(); }
}
/* Borra el aviso "Consultar" de las inscripciones cuyos jugadores ya figuran todos en el listado */
function catLimpiarAvisos_() {
  const sh = libro_().getSheetByName(H_INSC);
  const L = listadoCat_();
  const col = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map((x) => String(x).trim()).indexOf('control') + 1;
  let n = 0;
  catAvisos_().forEach((a) => {
    if (a.faltan.every((j) => buscarCat_(L, 'DAMAS', j) || buscarCat_(L, 'CABALLEROS', j))) { sh.getRange(a.fila, col).setValue(''); n++; }
  });
  return n;
}
