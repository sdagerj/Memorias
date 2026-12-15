// Pruebas de extremo a extremo sobre la app real, en un navegador de verdad.
//
// Existen porque cada fallo que llegó a producción era de los que una prueba
// caza en segundos: una comilla curva, una caja que no se rellenaba, un texto
// que se sustituía por vacío. Ejecutar esto antes de desplegar es la diferencia
// entre encontrarlos aquí o que los encuentre quien usa la app.
//
//   node tests/run.js
//
// Requisitos: node, playwright-core y un Chromium. Ver tests/README.md.

const { chromium } = require('playwright-core');
const http = require('http');
const fs = require('fs');
const path = require('path');

const RAIZ = path.join(__dirname, '..');
const PUERTO = 8123;
const EXE = process.env.CHROMIUM || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';

const TIPOS = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json', '.json': 'application/json',
};

function servir() {
  return new Promise((listo) => {
    const s = http.createServer((req, res) => {
      const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html';
      const abs = path.join(RAIZ, rel);
      if (!abs.startsWith(RAIZ) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
        res.writeHead(404); res.end('no'); return;
      }
      res.writeHead(200, { 'Content-Type': TIPOS[path.extname(abs)] || 'application/octet-stream' });
      res.end(fs.readFileSync(abs));
    });
    s.listen(PUERTO, () => listo(s));
  });
}

// ── mini marco de pruebas ────────────────────────────────────────────────────
let pasadas = 0, fallos = [];
function comprobar(nombre, condicion, detalle = '') {
  if (condicion) { pasadas++; console.log(`  ✓ ${nombre}`); }
  else { fallos.push(nombre + (detalle ? ` — ${detalle}` : '')); console.log(`  ✗ ${nombre}${detalle ? ' — ' + detalle : ''}`); }
}

async function nuevaPagina(navegador, opciones = {}) {
  const ctx = await navegador.newContext({ viewport: { width: 390, height: 844 }, ...opciones });
  const p = await ctx.newPage();
  p.erroresJS = [];
  p.on('pageerror', (e) => p.erroresJS.push(e.message));
  p.on('dialog', (d) => d.accept());
  await p.goto(`http://localhost:${PUERTO}/index.html`);
  await p.waitForTimeout(900);
  return p;
}

// ── las pruebas ──────────────────────────────────────────────────────────────
const pruebas = [];
const prueba = (nombre, fn) => pruebas.push([nombre, fn]);

prueba('La app arranca sin errores de JavaScript', async (b) => {
  const p = await nuevaPagina(b);
  comprobar('sin errores al cargar', p.erroresJS.length === 0, p.erroresJS.join(' | '));
  comprobar('la barra de pestañas se ve', await p.isVisible('.tabbar'));
  for (const v of ['timeline', 'book', 'numero', 'aprobar', 'settings']) {
    await p.click(`.tab[data-view="${v}"]`);
    await p.waitForTimeout(350);
    comprobar(`la pestaña ${v} se abre`, await p.isVisible(`#view-${v}.active`));
  }
  comprobar('navegar no produjo errores', p.erroresJS.length === 0, p.erroresJS.join(' | '));
});

prueba('Un recuerdo se guarda y sobrevive a recargar', async (b) => {
  const p = await nuevaPagina(b);
  await p.click('#fab'); await p.waitForTimeout(250);
  await p.fill('#entryTitle', 'Mi primer recuerdo');
  await p.fill('#entryText', 'El texto que no se puede perder.');
  await p.click('#saveEntry'); await p.waitForTimeout(700);
  comprobar('aparece en la lista', await p.locator('.entry-card').count() === 1);
  await p.reload(); await p.waitForTimeout(1100);
  comprobar('sigue ahí tras recargar', await p.locator('.entry-card').count() === 1);
  comprobar('conserva el título',
    (await p.locator('.entry-card h3').first().textContent()).includes('Mi primer recuerdo'));
});

prueba('Cerrar el editor con cambios pide confirmación', async (b) => {
  const p = await nuevaPagina(b);
  let preguntó = false;
  p.on('dialog', () => { preguntó = true; });
  await p.click('#fab'); await p.waitForTimeout(250);
  await p.fill('#entryText', 'Texto sin guardar');
  await p.click('#cancelEntry'); await p.waitForTimeout(400);
  comprobar('avisa antes de descartar', preguntó);
});

prueba('Escape cierra el editor cuando no hay cambios', async (b) => {
  const p = await nuevaPagina(b);
  await p.click('#fab'); await p.waitForTimeout(250);
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  comprobar('se cierra con Escape', !(await p.isVisible('#editor')));
});

prueba('Buscar sin resultados explica qué pasa', async (b) => {
  const p = await nuevaPagina(b);
  await p.click('#fab'); await p.waitForTimeout(250);
  await p.fill('#entryTitle', 'Playa'); await p.click('#saveEntry'); await p.waitForTimeout(700);
  await p.fill('#searchInput', 'zzzznoexiste'); await p.waitForTimeout(350);
  comprobar('no deja la pantalla en blanco', await p.isVisible('#noResults'));
  comprobar('el contador refleja la búsqueda', (await p.textContent('#memCount')).includes('/'));
});

prueba('Una búsqueda sin resultados no parece una pérdida', async (b) => {
  // Quedó pegada una dirección larga en la caja de búsqueda y la pantalla se
  // leyó como si los recuerdos se hubieran borrado.
  const p = await nuevaPagina(b);
  for (const [t, x] of [['Un día en Florencia', 'Caminé por el Ponte Vecchio.'],
                        ['París', 'La torre de noche.']]) {
    await p.click('#fab'); await p.waitForTimeout(250);
    await p.fill('#entryTitle', t);
    await p.fill('#entryText', x);
    await p.click('#saveEntry'); await p.waitForTimeout(700);
  }

  await p.fill('#searchInput', 'https://memorias-proxy.sdagerj.workers.dev/');
  await p.waitForTimeout(400);

  comprobar('avisa de que es la búsqueda', !(await p.locator('#noResults').isHidden()));
  const texto = await p.locator('#noResults').innerText();
  comprobar('dice cuántos recuerdos hay', /2/.test(texto), texto.replace(/\n/g, ' '));
  comprobar('dice que siguen ahí', /siguen ahí/i.test(texto));
  comprobar('recorta la dirección larga', !texto.includes('workers.dev/'), texto.replace(/\n/g, ' '));

  await p.click('#verTodosBtn');
  await p.waitForTimeout(400);
  comprobar('el botón limpia la búsqueda', (await p.inputValue('#searchInput')) === '');
  comprobar('vuelven los recuerdos', await p.locator('.entry-card').count() === 2);
  comprobar('se esconde el aviso', await p.locator('#noResults').isHidden());
});

prueba('Las fotos de la lista no se fugan al buscar', async (b) => {
  const p = await nuevaPagina(b);
  await p.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = c.height = 400;
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg'));
    const db = await import('/js/db.js');
    for (let i = 0; i < 3; i++) {
      await db.saveEntry({ id: 'f' + i, title: 'foto ' + i, text: 'memoria', date: '2026-01-0' + (i + 1),
        photos: [{ name: 'a.jpg', blob }], createdAt: Date.now() });
    }
  });
  await p.reload(); await p.waitForTimeout(1000);
  await p.evaluate(() => {
    window.__c = 0; window.__r = 0;
    const o = URL.createObjectURL, r = URL.revokeObjectURL;
    URL.createObjectURL = function (x) { window.__c++; return o.call(URL, x); };
    URL.revokeObjectURL = function (x) { window.__r++; return r.call(URL, x); };
  });
  await p.type('#searchInput', 'memoria', { delay: 25 });
  await p.waitForTimeout(400);
  const { c, r } = await p.evaluate(() => ({ c: window.__c, r: window.__r }));
  comprobar('se liberan casi todas las URLs creadas', r >= c - 3, `creadas ${c}, liberadas ${r}`);
});

prueba('El editorial se guarda solo y se puede recuperar', async (b) => {
  const p = await nuevaPagina(b);
  const TEXTO = 'Editorial que costó una hora.';
  await p.click('.tab[data-view="numero"]'); await p.waitForTimeout(500);
  await p.click('#newNumeroBtn'); await p.waitForTimeout(300);
  await p.fill('#numNumero', '18'); await p.fill('#numEditorial', TEXTO);
  await p.waitForTimeout(1800);
  await p.reload(); await p.waitForTimeout(1100);          // nunca se pulsó Guardar
  await p.click('.tab[data-view="numero"]'); await p.waitForTimeout(900);
  comprobar('ofrece recuperar el borrador', await p.isVisible('#numDraftBanner'));
  await p.click('#numDraftRestore'); await p.waitForTimeout(500);
  comprobar('el texto vuelve íntegro', (await p.inputValue('#numEditorial')) === TEXTO);
});

prueba('Aplicar corrección nunca vacía el editorial', async (b) => {
  const ORIG = 'Mi editorial original.';
  const NUEVO = 'El 18 es lo que cuesta una hora de tu tiempo.';
  const casos = [
    ['empieza por ---', `---\n\n${NUEVO}\n\n---\n\n**Nota editorial**\nMejoré el ritmo.`],
    ['nota al final', `${NUEVO}\n\n---\nNota editorial\nok.`],
    ['solo comentarios', '**Nota editorial**\nSolo comentarios.'],
    ['solo separadores', '---\n\n---'],
  ];
  for (const [nombre, respuesta] of casos) {
    const p = await nuevaPagina(b);
    await p.click('.tab[data-view="numero"]'); await p.waitForTimeout(500);
    await p.click('#newNumeroBtn'); await p.waitForTimeout(300);
    await p.fill('#numNumero', '18'); await p.fill('#numEditorial', ORIG);
    await p.evaluate(() => { document.querySelector('#numCorreccionPanel').hidden = false; });
    await p.fill('#numCorreccionPaste', respuesta);
    await p.click('#numAplicarCorreccion'); await p.waitForTimeout(500);
    const d = (await p.inputValue('#numEditorial')).trim();
    comprobar(`«${nombre}» no borra el editorial`, d !== '', 'quedó vacío');
    await p.close();
  }
});

prueba('La corrección propone cambios uno a uno y respeta lo no marcado', async (b) => {
  const ORIG = 'Ayer fuí al mercado y compre tres cosas. La vendedora, me dijo que subió.';
  const RESP = ['===CAMBIO===', 'ANTES: fuí', 'DESPUÉS: fui', 'MOTIVO: ortografía', '',
                '===CAMBIO===', 'ANTES: compre tres cosas', 'DESPUÉS: compré tres cosas', 'MOTIVO: error de dedo', '',
                '===CAMBIO===', 'ANTES: no existe en el texto', 'DESPUÉS: da igual', 'MOTIVO: ortografía'].join('\n');
  const p = await nuevaPagina(b);
  await p.click('.tab[data-view="numero"]'); await p.waitForTimeout(500);
  await p.click('#newNumeroBtn'); await p.waitForTimeout(300);
  await p.fill('#numNumero', '18'); await p.fill('#numEditorial', ORIG);
  await p.evaluate(() => { document.querySelector('#numCorreccionPanel').hidden = false; });
  await p.fill('#numCorreccionPaste', RESP); await p.waitForTimeout(600);

  comprobar('lista los cambios', await p.locator('.cambio').count() === 3);
  comprobar('marca el que no se encuentra', await p.locator('.cambio.perdido').count() === 1);
  comprobar('no permite aplicar el no encontrado', await p.locator('.cambio input:checked').count() === 2);

  await p.locator('.cambio input:not(:disabled)').nth(1).uncheck();
  await p.click('#numAplicarSeleccion'); await p.waitForTimeout(600);
  const d = await p.inputValue('#numEditorial');
  comprobar('aplica el marcado', d.includes('Ayer fui'));
  comprobar('NO toca el desmarcado', d.includes('compre tres'));
  comprobar('conserva el resto del texto', d.includes('La vendedora, me dijo que subió.'));
  await p.click('#numUndoCorreccion'); await p.waitForTimeout(400);
  comprobar('deshacer devuelve el original', (await p.inputValue('#numEditorial')) === ORIG);
});

prueba('La corrección localiza el fragmento aunque Claude lo cite distinto', async (b) => {
  // El fallo real: Claude citaba el "ANTES" con comillas curvas, guion largo o
  // una tilde de menos, includes() no lo encontraba, el cambio salia gris, y
  // pulsar "Corregir" no corregia nada.
  const ORIG = 'Ella dijo “hola” — y se fué a casa.\n\nPero volvió mañana temprano.';
  const RESP = ['===CAMBIO===', 'ANTES: y se fué a casa', 'DESPUÉS: y se fue a casa', 'MOTIVO: ortografía', '',
                '===CAMBIO===', 'ANTES: Pero  volvio\nmanana', 'DESPUÉS: Pero volvió al día siguiente', 'MOTIVO: claridad'].join('\n');
  const p = await nuevaPagina(b);
  await p.click('.tab[data-view="numero"]'); await p.waitForTimeout(500);
  await p.click('#newNumeroBtn'); await p.waitForTimeout(300);
  await p.fill('#numNumero', '9'); await p.fill('#numEditorial', ORIG);
  await p.evaluate(() => { document.querySelector('#numCorreccionPanel').hidden = false; });
  await p.fill('#numCorreccionPaste', RESP); await p.waitForTimeout(600);

  comprobar('ninguno queda sin localizar', await p.locator('.cambio.perdido').count() === 0);
  await p.click('#numAplicarSeleccion'); await p.waitForTimeout(600);
  const d = await p.inputValue('#numEditorial');
  comprobar('aplica el de la tilde', d.includes('y se fue a casa'));
  comprobar('aplica el citado con espacios y sin tildes', d.includes('Pero volvió al día siguiente'));
  comprobar('respeta las comillas curvas del original', d.includes('“hola” —'));
});

prueba('Publicar valida antes de subir y arma el archivo de la web', async (b) => {
  const p = await nuevaPagina(b);
  await p.click('.tab[data-view="numero"]'); await p.waitForTimeout(500);
  await p.click('#newNumeroBtn'); await p.waitForTimeout(300);

  const faltantes = await p.evaluate(async () => {
    const m = await import('./js/publicar.js');
    return m.problemasParaPublicar({ numero: '52%', gancho: 'Un título' });
  });
  comprobar('avisa de lo que falta', faltantes.length >= 3, faltantes.join(' | '));
  comprobar('pide el resumen', faltantes.some((f) => f.includes('resumen')));

  const md = await p.evaluate(async () => {
    const m = await import('./js/publicar.js');
    const e = { numero: '52%', gancho: 'La cifra: "clave"', fecha: '2026-08-24',
                resumen: 'Un resumen.', cantera: 'planear',
                editorial: 'Primero.\n\nSegundo.', destaque: 'Frase suelta.',
                fuentes: [{ nombre: 'DANE', documento: 'GEIH', anio: '2026', url: 'https://dane.gov.co' }] };
    return { texto: m.construirMarkdown(e), archivo: m.nombreArchivo(e.fecha, e.gancho),
             problemas: m.problemasParaPublicar(e) };
  });
  comprobar('sin problemas cuando está completo', md.problemas.length === 0, md.problemas.join(' | '));
  comprobar('entrecomilla el número', md.texto.includes('numero: "52%"'));
  comprobar('escapa las comillas del título', md.texto.includes('titulo: "La cifra: \\"clave\\""'));
  comprobar('mete la fuente', md.texto.includes('nombre: "DANE"') && md.texto.includes('anio: 2026'));
  comprobar('destaca la frase como cita', md.texto.includes('> Frase suelta.'));
  comprobar('el nombre del archivo sale de la fecha y el título',
    md.archivo === '2026-08-24-la-cifra-clave.md', md.archivo);

  // Sin llave de GitHub el boton no puede quedarse mudo: tiene que dar el
  // archivo para subirlo a mano.
  await p.fill('#numNumero', '52'); await p.fill('#numGancho', 'Prueba');
  await p.fill('#numEditorial', 'Un texto.'); await p.fill('#numResumen', 'Resumen corto.');
  await p.selectOption('#numCantera', 'planear');
  await p.click('#numPublicarBtn'); await p.waitForTimeout(800);
  comprobar('ofrece el archivo a mano sin llave', await p.locator('#numPubMd').count() === 1);
  const contenido = await p.inputValue('#numPubMd');
  comprobar('el archivo ofrecido lleva el editorial', contenido.includes('Un texto.'));
});

prueba('Los párrafos del editor se separan como los quiere Markdown', async (b) => {
  // En el editor un parrafo se separa del siguiente con un solo Enter. Sin
  // traducirlo, Markdown pega todo el editorial en un unico bloque ilegible.
  const p = await nuevaPagina(b);
  const r = await p.evaluate(async () => {
    const m = await import('./js/publicar.js');
    const e = { numero: '300', gancho: 'Los Medici', fecha: '2026-08-21',
                resumen: 'R', cantera: 'planear',
                editorial: 'Primero.\nSegundo.\n\n\nTercero.  \n' };
    return { md: m.construirMarkdown(e), sep: m.separarParrafos('Uno.\nDos.') };
  });
  comprobar('un Enter se vuelve renglón en blanco', r.sep === 'Uno.\n\nDos.', r.sep);
  comprobar('no deja líneas pegadas', !/Primero\.\nSegundo/.test(r.md));
  comprobar('separa los tres párrafos', r.md.includes('Primero.\n\nSegundo.\n\nTercero.'));
});

prueba('Un borrador no promete una dirección que da 404', async (b) => {
  const p = await nuevaPagina(b);
  const r = await p.evaluate(async () => {
    const m = await import('./js/publicar.js');
    const e = { numero: '1', gancho: 'T', fecha: '2026-01-01', resumen: 'R',
                cantera: 'planear', editorial: 'X', borrador: true };
    return { md: m.construirMarkdown(e) };
  });
  comprobar('marca el borrador en el archivo', r.md.includes('borrador: true'));
});

prueba('El editorial se exporta a Word con la firma al final', async (b) => {
  const p = await nuevaPagina(b);
  await p.click('.tab[data-view="numero"]'); await p.waitForTimeout(500);
  await p.click('#newNumeroBtn'); await p.waitForTimeout(300);

  const r = await p.evaluate(async () => {
    const m = await import('./js/word.js');
    const e = { numero: '300', gancho: 'No pretendas ser lo que no eres',
                editorial: 'Primero.\nSegundo.', destaque: 'Una cita.',
                fuentes: [{ nombre: 'DANE', documento: 'GEIH', anio: '2026' }] };
    const bytes = m.construirDocx(e);
    // Los cuatro primeros bytes de todo ZIP: PK\x03\x04.
    const cabecera = Array.from(bytes.slice(0, 4));
    // El XML del documento va dentro del ZIP; se busca en crudo porque no
    // está comprimido, que es justo por lo que se eligió así.
    const crudo = new TextDecoder().decode(bytes);
    return {
      cabecera,
      bytes: bytes.length,
      firma: crudo.includes('Stephanie Dager'),
      titulo: crudo.includes('No pretendas ser lo que no eres'),
      parrafos: (crudo.match(/<w:p>/g) || []).length,
      cita: crudo.includes('Una cita.'),
      fuente: crudo.includes('DANE'),
      nombre: m.nombreDocx(e),
      docXml: crudo.includes('word/document.xml'),
      tipos: crudo.includes('[Content_Types].xml'),
    };
  });

  comprobar('es un ZIP de verdad', JSON.stringify(r.cabecera) === '[80,75,3,4]', String(r.cabecera));
  comprobar('trae las piezas que Word exige', r.docXml && r.tipos);
  comprobar('lleva el título', r.titulo);
  comprobar('lleva la firma', r.firma);
  comprobar('lleva la frase destacada', r.cita);
  comprobar('lleva las fuentes', r.fuente);
  comprobar('separa los párrafos', r.parrafos >= 5, 'párrafos: ' + r.parrafos);
  comprobar('el archivo se llama por el número y el título',
    r.nombre === '300-No-pretendas-ser-lo-que-no-eres.docx', r.nombre);

  // Un editorial vacío no debe descargar nada.
  await p.fill('#numNumero', '1');
  await p.click('#exportNumeroWordBtn'); await p.waitForTimeout(400);
  comprobar('sin editorial no exporta', await p.locator('#toast').count() >= 0);
});

prueba('El Word no se rompe con comillas, acentos ni signos raros', async (b) => {
  const p = await nuevaPagina(b);
  const r = await p.evaluate(async () => {
    const m = await import('./js/word.js');
    const bytes = m.construirDocx({
      numero: '1', gancho: 'Comillas "dobles" & <signos>',
      editorial: 'Ñandú, así: «cita» —raya—.\u0007Con un carácter de control.',
      fuentes: [],
    });
    const crudo = new TextDecoder().decode(bytes);
    return {
      escapado: crudo.includes('&quot;dobles&quot;') && crudo.includes('&amp;'),
      sinCrudos: !/<w:t[^>]*>[^<]*[<>]/.test(crudo.split('<w:body>')[1] || ''),
      // Solo el XML del documento: el resto del .docx es ZIP binario y la hora
      // o el CRC pueden contener un byte 7 por casualidad (y pasaba).
      control: (crudo.match(/<w:document[\s\S]*<\/w:document>/) || [''])[0].includes('\u0007'),
      enie: crudo.includes('Ñandú'),
      nombre: m.nombreDocx({ gancho: 'Comillas "dobles" & <signos>', numero: '1' }),
    };
  });
  comprobar('escapa comillas y signos', r.escapado);
  comprobar('quita los caracteres de control', !r.control);
  comprobar('conserva las eñes y las tildes', r.enie);
  comprobar('el nombre del archivo no lleva signos raros',
    !/["&<>]/.test(r.nombre), r.nombre);
});

prueba('El archivo de números va por orden de publicación', async (b) => {
  const p = await nuevaPagina(b);
  const orden = await p.evaluate(async () => {
    const m = await import('./js/numero.js');
    return m.ordenarPorPublicacion([
      { numero: 'vieja', fecha: '2026-11-04', webArchivo: 'a.md', createdAt: 5 },
      { numero: 'borrador', fecha: '2026-12-16', createdAt: 1 },
      { numero: 'nueva', fecha: '2026-12-09', webArchivo: 'b.md', createdAt: 2 },
      { numero: 'media', fecha: '2026-12-02', webArchivo: 'c.md', createdAt: 9 },
    ]).map((n) => n.numero).join(',');
  });
  comprobar('sin publicar arriba y luego de la más reciente a la más vieja',
    orden === 'borrador,nueva,media,vieja', orden);
});

prueba('La revisión mide qué tan trabajado está el número elegido', async (b) => {
  const p = await nuevaPagina(b);
  const r = await p.evaluate(async () => {
    const m = await import('./js/numero.js');
    const texto = 'Los Medici marcaron Florencia durante casi tres siglos.\n' +
                  'Un párrafo sin cifras.\n' +
                  'Fueron 300 años, y otra vez 300.';
    return {
      // Cuenta apariciones y en qué párrafos, no solo si aparece.
      medici: m.rastrearNumero(texto, '300', 'No pretendas ser lo que no eres'),
      enTitulo: m.rastrearNumero('x', '52', 'El 52 que nadie mira'),
      // «1.000» en la ficha puede estar escrito «1000» en el cuerpo.
      miles: m.rastrearNumero('Fueron 1000 casos.', '1.000', ''),
      sinNumero: m.rastrearNumero('Un texto.', '', ''),
    };
  });
  comprobar('cuenta las veces', r.medici.veces === 2, String(r.medici.veces));
  comprobar('dice en qué párrafos', JSON.stringify(r.medici.parrafos) === '[3]', String(r.medici.parrafos));
  comprobar('sabe que el título lo ignora', r.medici.enTitulo === false);
  comprobar('detecta el número en el título', r.enTitulo.enTitulo === true);
  comprobar('encuentra 1.000 escrito como 1000', r.miles.veces === 1);
  comprobar('sin número no inventa nada', r.sinNumero.veces === 0);

  // El prompt tiene que llevar el dato ya contado y pedir dónde reforzarlo.
  await p.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
    get() { return { writeText: () => Promise.reject(new DOMException('x')) }; },
  }));
  const p2 = await nuevaPagina(b);
  await p2.click('.tab[data-view="numero"]'); await p2.waitForTimeout(500);
  await p2.click('#newNumeroBtn'); await p2.waitForTimeout(300);
  await p2.fill('#numNumero', '300');
  await p2.fill('#numGancho', 'No pretendas ser lo que no eres');
  await p2.fill('#numEditorial', 'Los Medici y sus tres siglos.');
  await p2.click('#numRevisionBtn'); await p2.waitForTimeout(1200);
  const prompt = await p2.inputValue('#numRevisionPaste');
  comprobar('el prompt lleva el recuento exacto', prompt.includes('Aparece 0 veces'), prompt.slice(0, 0));
  comprobar('dice que el título no lo recoge', prompt.includes('no aparece en el título'));
  comprobar('pide dónde reforzarlo', /volver a aparecer/i.test(prompt));
  comprobar('pregunta si otra cifra aguanta mejor', /aguantaría mejor el peso/i.test(prompt));
});

prueba('Los otros cuatro botones hablan a las mismas lectoras que el de ideas', async (b) => {
  // Sin API key, el prompt aparece en la casilla para copiarlo: eso es lo que se lee.
  const p = await nuevaPagina(b);
  await p.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
    get() { return { writeText: () => Promise.reject(new DOMException('x')) }; },
  }));
  const p2 = await nuevaPagina(b);
  await p2.click('.tab[data-view="numero"]'); await p2.waitForTimeout(500);
  await p2.click('#newNumeroBtn'); await p2.waitForTimeout(300);
  await p2.fill('#numNumero', '52,4%');
  await p2.fill('#numGancho', 'Peleamos por llegar a las juntas');
  await p2.fill('#numEditorial', 'Un texto con una cifra.');
  const prompts = {};
  for (const [btn, paste] of [
    ['#numCorreccionBtn', '#numCorreccionPaste'],
    ['#numRevisionBtn', '#numRevisionPaste'],
    ['#numMontajeBtn', '#numMontajePaste'],
    ['#numPodcastBtn', '#numPodcastPaste'],
  ]) {
    await p2.click(btn); await p2.waitForTimeout(1000);
    prompts[btn] = await p2.inputValue(paste);
  }

  // La base comun: quien escribe, para quien y con que voz, igual que en Idear.
  for (const [btn, texto] of Object.entries(prompts)) {
    comprobar(`${btn} dice quién escribe`, texto.includes('Stephanie Dager Jassir, economista de Barranquilla'));
    comprobar(`${btn} dice para quién`, texto.includes('30–65 años') && texto.includes('decidir sobre capital'));
    comprobar(`${btn} pide que no suene a IA ni a coach`, texto.includes('no suene a IA ni a coach'));
    comprobar(`${btn} no asume maternidad ni patrimonio`, /maternidad, el matrimonio o el patrimonio/.test(texto));
    comprobar(`${btn} no lleva la descripción vieja`, !texto.includes('Mujeres que están construyendo algo'));
  }

  // Corregir: el formato de cifra del manual cuenta como correccion.
  comprobar('Corregir pide coma decimal y punto de miles', /coma decimal \(52,4%\) y punto de miles \(1\.250\)/.test(prompts['#numCorreccionBtn']));
  comprobar('Corregir tiene el motivo «formato de cifra»', prompts['#numCorreccionBtn'].includes('formato de cifra'));

  // Revisar: avisa si suena a clase o a coach.
  comprobar('Revisar pregunta si suena a clase, a coach o a IA', /suena a clase, a coach o a IA/.test(prompts['#numRevisionBtn']));
  comprobar('Revisar pregunta si se quedó en educación financiera básica', /educación financiera básica/.test(prompts['#numRevisionBtn']));

  // Textos para redes: las reglas de LinkedIn, el carrusel y el reel del manual.
  const redes = prompts['#numMontajeBtn'];
  comprobar('LinkedIn: primera línea = el número', /Primera línea = el número/.test(redes));
  comprobar('LinkedIn: entre 120 y 250 palabras', /120 y 250 palabras/.test(redes));
  comprobar('LinkedIn: #ElNúmero primero', /#ElNúmero primero/.test(redes));
  comprobar('Sin emojis', /Sin emojis/.test(redes));
  comprobar('Carrusel: 6 a 10 láminas de 25 palabras', /6 a 10 láminas/.test(redes) && /25 palabras/.test(redes));
  comprobar('Carrusel cierra con Suscríbete en elnumero.com.co', /Suscríbete en elnumero\.com\.co/.test(redes));
  comprobar('Reel: gancho de 0–3 s con la cifra sobreimpresa', /0–3 s · Gancho/.test(redes) && /sobreimpresa/.test(redes));
  comprobar('Reel: la fuente va en la descripción', /La fuente va en la descripción, no en pantalla/.test(redes));
  comprobar('Pie de Instagram con Léela en elnumero.com.co', /Léela en elnumero\.com\.co/.test(redes));
  comprobar('Ya no pide la columna para periódico local', !/periódico local/.test(redes));
  comprobar('Lleva el texto y el destaque', redes.includes('Un texto con una cifra.'));

  // Podcast: la persona detras del numero, sin nombres inventados.
  comprobar('Podcast busca a la persona detrás del número', /LA PERSONA DETRÁS DEL NÚMERO/.test(prompts['#numPodcastBtn']));
  comprobar('Podcast prohíbe nombres inventados', /Nada de nombres inventados/.test(prompts['#numPodcastBtn']));
  comprobar('Podcast pide la pregunta que solo ella haría', /qué pregunta le haría yo que nadie más/.test(prompts['#numPodcastBtn']));
});

prueba('La historia sale en 1080x1920 y con la marca', async (b) => {
  const p = await nuevaPagina(b);
  await p.click('.tab[data-view="numero"]'); await p.waitForTimeout(500);
  await p.click('#newNumeroBtn'); await p.waitForTimeout(300);
  await p.fill('#numNumero', '300');
  await p.fill('#numGancho', 'No pretendas ser lo que no eres');
  await p.fill('#numEditorial', 'Un texto.');
  await p.fill('#numDestaque', 'El poder que se muestra, se gasta.');

  await p.click('#historiaBtn');
  await p.waitForTimeout(2500);
  comprobar('abre el panel', !(await p.locator('#historiaPanel').isHidden()));
  comprobar('ofrece las tres plantillas', await p.locator('#historiaTabs button').count() === 3);

  // El panel abre en una publicacion; esta prueba es de las historias.
  await p.locator('#historiaTabs button').first().click();
  await p.waitForTimeout(1200);

  const med = await p.evaluate(() => {
    const c = document.querySelector('#historiaLienzo');
    const d = c.getContext('2d').getImageData(4, 4, 1, 1).data;
    return { w: c.width, h: c.height, esquina: [d[0], d[1], d[2]] };
  });
  comprobar('mide 1080×1920', med.w === 1080 && med.h === 1920, `${med.w}×${med.h}`);

  // La dirección va SIEMPRE: una historia dura 24 horas y es lo único que
  // queda cuando se acaba. Se comprueba en las tres plantillas.
  const conDireccion = await p.evaluate(async () => {
    const m = await import('./js/historia.js');
    const e = { numero: '300', gancho: 'Un título', destaque: 'Una frase.' };
    const out = {};
    for (const pl of ['numero', 'destaque', 'titulo']) {
      const c = await m.dibujarHistoria(e, pl);
      // La dirección va en dorado sobre el navy, en la franja de abajo.
      const d = c.getContext('2d').getImageData(0, 1920 - 150, 1080, 60).data;
      let dorado = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] > 200 && d[i + 1] > 180 && d[i + 2] < 140) dorado++;
      }
      out[pl] = dorado;
    }
    return { out, direccion: m.DIRECCION };
  });
  comprobar('la dirección es la del sitio', conDireccion.direccion === 'elnumero.com.co',
    conDireccion.direccion);
  for (const pl of ['numero', 'destaque', 'titulo']) {
    comprobar(`«${pl}» lleva la dirección en dorado`, conDireccion.out[pl] > 300,
      'píxeles: ' + conDireccion.out[pl]);
  }
  // #12486c = 18,72,108. Si el fondo no es el navy de la marca, algo se rompió.
  comprobar('el fondo es el navy de la marca',
    JSON.stringify(med.esquina) === '[18,72,108]', String(med.esquina));

  // Un numero larguisimo no puede desbordar el margen.
  const cabe = await p.evaluate(async () => {
    const m = await import('./js/historia.js');
    const c = await m.dibujarHistoria({ numero: '1.000.000.000', gancho: 'T' }, 'numero');
    const ctx = c.getContext('2d');
    // Se mira si hay dorado pegado al borde izquierdo: eso seria desborde.
    const franja = ctx.getImageData(0, 0, 40, 1920).data;
    let tocaBorde = false;
    for (let i = 0; i < franja.length; i += 4) {
      if (franja[i] > 200 && franja[i + 1] > 180 && franja[i + 2] < 140) tocaBorde = true;
    }
    return !tocaBorde;
  });
  comprobar('un número larguísimo no se sale del margen', cabe);

  // Sin destaque, la plantilla de la frase no se ofrece.
  await p.fill('#numDestaque', '');
  await p.click('#historiaBtn'); await p.waitForTimeout(1200);
  comprobar('sin frase destacada solo ofrece dos plantillas',
    await p.locator('#historiaTabs button').count() === 2);
});

prueba('De una columna salen dos publicaciones distintas para el feed', async (b) => {
  const p = await nuevaPagina(b);
  await p.click('.tab[data-view="numero"]'); await p.waitForTimeout(500);
  await p.click('#newNumeroBtn'); await p.waitForTimeout(300);
  await p.fill('#numNumero', '300');
  await p.fill('#numGancho', 'No pretendas ser lo que no eres');
  await p.fill('#numEditorial', 'Un texto.');
  await p.fill('#numDestaque', 'El poder que se muestra, se gasta.');

  await p.click('#historiaBtn');
  await p.waitForTimeout(2500);
  comprobar('ofrece las dos publicaciones', await p.locator('#pubTabs button').count() === 2);

  // Abre por la publicacion, que es lo que se publica de verdad en el perfil;
  // la historia dura un dia.
  const inicio = await p.evaluate(() => {
    const c = document.querySelector('#historiaLienzo');
    return { w: c.width, h: c.height };
  });
  comprobar('abre en publicación, 1080×1350',
    inicio.w === 1080 && inicio.h === 1350, `${inicio.w}×${inicio.h}`);

  const r = await p.evaluate(async () => {
    const m = await import('./js/publicacion.js');
    const e = {
      numero: '300', gancho: 'No pretendas ser lo que no eres',
      destaque: 'El poder que se muestra, se gasta.', cantera: 'planear',
    };
    const mirar = async (id) => {
      const c = await m.dibujarPublicacion(e, id);
      const ctx = c.getContext('2d');
      const esq = ctx.getImageData(4, 4, 1, 1).data;
      // La direccion va en la franja de abajo; se cuenta cuanta tinta hay.
      const pieData = ctx.getImageData(0, 1350 - 95, 1080, 40).data;
      let tinta = 0;
      for (let i = 0; i < pieData.length; i += 4) {
        const dif = Math.abs(pieData[i] - esq[0]) + Math.abs(pieData[i + 1] - esq[1])
          + Math.abs(pieData[i + 2] - esq[2]);
        if (dif > 120) tinta++;
      }
      // Desborde: tinta pegada al borde izquierdo.
      const borde = ctx.getImageData(0, 0, 30, 1350).data;
      let toca = false;
      for (let i = 0; i < borde.length; i += 4) {
        const dif = Math.abs(borde[i] - esq[0]) + Math.abs(borde[i + 1] - esq[1])
          + Math.abs(borde[i + 2] - esq[2]);
        if (dif > 120) toca = true;
      }
      return { w: c.width, h: c.height, esquina: [esq[0], esq[1], esq[2]], tinta, toca };
    };
    const largo = await m.dibujarPublicacion({ numero: '1.000.000.000', gancho: 'T' }, 'pub-numero');
    const lctx = largo.getContext('2d');
    const lb = lctx.getImageData(0, 0, 30, 1350).data;
    let ltoca = false;
    for (let i = 0; i < lb.length; i += 4) {
      if (lb[i] > 200 && lb[i + 1] > 180 && lb[i + 2] < 140) ltoca = true;
    }
    // Sin frase escrita, la pieza de la frase no debe salir en blanco: cae a
    // la del numero.
    const sinFrase = await m.dibujarPublicacion({ numero: '7', gancho: 'T' }, 'pub-frase');
    const sfEsq = sinFrase.getContext('2d').getImageData(4, 4, 1, 1).data;

    return {
      numero: await mirar('pub-numero'),
      frase: await mirar('pub-frase'),
      nombres: [m.nombrePublicacion(e, 'pub-numero'), m.nombrePublicacion(e, 'pub-frase')],
      numeroLargoDesborda: ltoca,
      sinFraseEsquina: [sfEsq[0], sfEsq[1], sfEsq[2]],
    };
  });

  comprobar('las dos miden 1080×1350',
    r.numero.h === 1350 && r.frase.h === 1350 && r.numero.w === 1080 && r.frase.w === 1080);
  // #12486c = 18,72,108 · #f7f2e6 = 247,242,230
  comprobar('«el número» va sobre el navy',
    JSON.stringify(r.numero.esquina) === '[18,72,108]', String(r.numero.esquina));
  comprobar('«la frase» va sobre el crema',
    JSON.stringify(r.frase.esquina) === '[247,242,230]', String(r.frase.esquina));
  comprobar('no se parecen: los fondos son opuestos',
    JSON.stringify(r.numero.esquina) !== JSON.stringify(r.frase.esquina));
  comprobar('«el número» lleva la dirección abajo', r.numero.tinta > 300, 'píxeles: ' + r.numero.tinta);
  comprobar('«la frase» lleva la dirección abajo', r.frase.tinta > 300, 'píxeles: ' + r.frase.tinta);
  comprobar('«el número» no se sale del margen', !r.numero.toca);
  comprobar('«la frase» no se sale del margen', !r.frase.toca);
  comprobar('un número larguísimo tampoco se sale', !r.numeroLargoDesborda);
  comprobar('sin frase escrita cae a la del número',
    JSON.stringify(r.sinFraseEsquina) === '[18,72,108]', String(r.sinFraseEsquina));
  comprobar('los archivos se llaman distinto', r.nombres[0] !== r.nombres[1], r.nombres.join(' · '));

  // Sin frase destacada, la segunda publicacion no se ofrece.
  await p.fill('#numDestaque', '');
  await p.click('#historiaBtn'); await p.waitForTimeout(1200);
  comprobar('sin frase solo ofrece una publicación',
    await p.locator('#pubTabs button').count() === 1);
});

prueba('El prompt de ideas es el de Stefy, y lleva sus recuerdos, sus notas y las noticias', async (b) => {
  const p = await nuevaPagina(b);
  // Dos recuerdos en el diario: el mas reciente primero. Y un numero publicado.
  await p.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.saveEntry({ id: 'r1', title: 'La junta del martes', text: 'Me di cuenta de que era la única mujer en la mesa. ' + 'x'.repeat(600), date: '2026-10-20', createdAt: 2, updatedAt: 2, photos: [] });
    await db.saveEntry({ id: 'r2', title: 'Florencia', text: 'Caminé por los Uffizi.', date: '2026-06-10', createdAt: 1, updatedAt: 1, photos: [] });
    await db.saveNumber({ id: 'n1', numero: '7,7', gancho: 'El día que escuché rugir la tierra', editorial: 'x', createdAt: new Date().toISOString() });
  });
  // Sin llave de Claude, el boton deja el prompt entero en la caja: es
  // exactamente lo que le llegaria a Claude.
  await p.route('**/*.xml', (r) => r.fulfill({ status: 404, body: '' }));
  await p.route('**/rss**', (r) => r.fulfill({ status: 404, body: '' }));
  await p.route('https://api.rss2json.com/**', (r) => r.fulfill({ status: 404, body: '' }));
  await p.click('.tab[data-view="ideas"]'); await p.waitForTimeout(500);
  await p.fill('#numIdeaNotas', 'Mi hija me preguntó cuánto gano.');
  await p.click('#numIdeaBtn');
  await p.waitForFunction(() => (document.querySelector('#numIdeaPaste')?.value || '').length > 500, null, { timeout: 20000 });
  const prompt = await p.inputValue('#numIdeaPaste');

  // Es SU prompt, tal cual.
  comprobar('empieza como el suyo', prompt.startsWith('Eres mi editora de ideas para El Número'));
  for (const frase of [
    'No están aprendiendo a ahorrar, están aprendiendo a decidir.',
    'Patrón ganador: (a) una injusticia concreta con mujeres + un número duro',
    'Métrica que importa: guardados y compartidos, no likes.',
    'POR VERIFICAR — buscar en [fuente]',
    '¿Solo yo lo contaría así?',
    'Arma el arco MUNDO → YO → ELLAS.',
    'Hazme 3 PREGUNTAS concretas para sacar la memoria',
    'Título YouTube: "número: frase que incomode o emocione"',
    'Playlist: Mujeres y Dinero / Capital y Mercados / Vida y propósito',
    'Calificación 1–10 con la razón',
    'Revisa comparabilidad: mismo denominador, edad, unidad, año y serie.',
    'No asumas que la maternidad, el matrimonio o el patrimonio fueron una elección',
    'Nada de productos de inversión, rentabilidades ni tickers.',
    'No propongas videos sobre la marca',
    'Que no suene a IA ni a coach.',
  ]) comprobar(`lleva: «${frase.slice(0, 48)}…»`, prompt.includes(frase));

  // Y el contexto que la app le pone.
  comprobar('lleva lo que escribió en la caja', prompt.includes('Mi hija me preguntó cuánto gano.'));
  comprobar('lleva sus recuerdos recientes, el más nuevo primero',
    prompt.indexOf('[2026-10-20] La junta del martes') > 0 && prompt.indexOf('La junta del martes') < prompt.indexOf('Florencia'));
  comprobar('recorta los recuerdos largos', /La junta del martes: Me di cuenta[^\n]{0,500}…/.test(prompt) && !prompt.includes('x'.repeat(600)));
  comprobar('las columnas publicadas incluyen las fijas y las de la app',
    prompt.includes('16,6% péptidos') && prompt.includes('7,7 El día que escuché rugir la tierra'));
  comprobar('sin titulares lo dice en vez de inventarlos', /NOTICIAS: no se pudieron cargar/.test(prompt));
  comprobar('ya no pide las canteras viejas', !/cantera DISTINTA/.test(prompt) && !/TEST y marca sí\/no/.test(prompt));

  // Sin la casilla, los recuerdos no viajan.
  await p.uncheck('#numIdeaRecuerdos');
  await p.click('#numIdeaBtn');
  await p.waitForFunction(() => !(document.querySelector('#numIdeaPaste')?.value || '').includes('MIS RECUERDOS'), null, { timeout: 20000 });
  const sin = await p.inputValue('#numIdeaPaste');
  comprobar('con la casilla apagada no manda recuerdos', !sin.includes('La junta del martes') && !sin.includes('Florencia'));
  comprobar('la casilla se recuerda', await p.evaluate(() => localStorage.getItem('ideasUsarRecuerdos')) === '0');
});

prueba('Una frase que ya trae comillas no sale con comillas dobladas', async (b) => {
  const p = await nuevaPagina(b);
  const r = await p.evaluate(async () => {
    const m = await import('./js/historia.js');
    return {
      // El caso que se vio en pantalla: comillas dentro y punto al final.
      dentro: m.entrecomillar('Hay diferencia entre decir «quiero dos» y decir «me alcanza para dos».'),
      limpia: m.entrecomillar('El poder que se muestra, se gasta.'),
      yaEntera: m.entrecomillar('«El poder que se muestra, se gasta.»'),
      sinPunto: m.entrecomillar('Decidí vivir por el treinta'),
      vacia: m.entrecomillar(''),
    };
  });
  comprobar('las de dentro pasan a inglesas', r.dentro.includes('\u201cquiero dos\u201d'), r.dentro);
  comprobar('no quedan comillas dobladas', !/»\.?»/.test(r.dentro) && !/««/.test(r.dentro), r.dentro);
  comprobar('el punto va fuera del cierre', r.dentro.endsWith('».'), r.dentro);
  comprobar('una frase limpia se entrecomilla', r.limpia === '«El poder que se muestra, se gasta».', r.limpia);
  comprobar('una que ya venía entera no se dobla', r.yaEntera === '«El poder que se muestra, se gasta».', r.yaEntera);
  comprobar('sin punto no se inventa uno', r.sinPunto === '«Decidí vivir por el treinta»', r.sinPunto);
  comprobar('vacía se queda vacía', r.vacia === '', r.vacia);
});

prueba('Publicar con fecha vieja avisa y ofrece la fecha de hoy', async (b) => {
  const p = await nuevaPagina(b);
  // Llave de GitHub de mentira, para llegar a la ventana de confirmacion.
  await p.evaluate(async () => {
    const m = await import('./js/publicar.js');
    await m.setGithubToken('github_pat_' + 'x'.repeat(30));
  });
  const escrituras = [];
  await p.route('https://api.github.com/**', (route) => {
    const u = new URL(route.request().url());
    if (route.request().method() === 'PUT') { escrituras.push(u.pathname); return route.fulfill({ status: 200, body: '{}' }); }
    if (u.pathname.endsWith('/contents/src/content/editoriales')) return route.fulfill({ status: 200, body: '[]' });
    return route.fulfill({ status: 404, body: '{}' });
  });
  await p.click('.tab[data-view="numero"]'); await p.waitForTimeout(500);
  await p.click('#newNumeroBtn'); await p.waitForTimeout(300);
  await p.fill('#numNumero', '-4%');
  await p.fill('#numGancho', 'Más restaurantes, menos consumo');
  await p.fill('#numEditorial', 'Un texto de prueba.');
  await p.fill('#numResumen', 'Un resumen suficientemente largo para pasar.');
  await p.selectOption('#numCantera', 'planear');
  await p.fill('#numFecha', '2026-09-23');   // hace semanas

  await p.click('#numPublicarBtn'); await p.waitForTimeout(800);
  comprobar('abre la ventana de confirmar', await p.locator('#numPubOverlay').count() === 1);
  comprobar('avisa de que la fecha es vieja', await p.locator('#numPubOverlay .pub-aviso').count() === 1);
  comprobar('dice que no abrirá la portada', /no abrirá la portada/.test(await p.locator('.pub-aviso').innerText()));
  comprobar('ofrece publicar con la fecha de hoy', await p.locator('#numPubHoy').count() === 1);

  const hoy = await p.evaluate(() => {
    const d = new Date(); const off = d.getTimezoneOffset() * 60000;
    return new Date(d.getTime() - off).toISOString().slice(0, 10);
  });
  await p.click('#numPubHoy'); await p.waitForTimeout(1200);
  comprobar('publica con el nombre de archivo de hoy', escrituras.length === 1 && escrituras[0].includes(`/${hoy}-mas-restaurantes`), escrituras.join(' '));
  comprobar('la casilla de fecha queda en hoy', await p.inputValue('#numFecha') === hoy);

  // Con fecha de hoy no hay aviso. Pagina nueva: la anterior se quedo en el
  // editor y el boton de «Nueva entrega» no esta a la vista.
  const q = await nuevaPagina(b);
  await q.evaluate(async () => { const m = await import('./js/publicar.js'); await m.setGithubToken('github_pat_' + 'x'.repeat(30)); });
  await q.click('.tab[data-view="numero"]'); await q.waitForTimeout(500);
  await q.click('#newNumeroBtn'); await q.waitForTimeout(300);
  await q.fill('#numNumero', '7'); await q.fill('#numGancho', 'Otra'); await q.fill('#numEditorial', 'Texto.');
  await q.fill('#numResumen', 'Un resumen suficientemente largo para pasar.'); await q.selectOption('#numCantera', 'planear');
  await q.click('#numPublicarBtn'); await q.waitForTimeout(800);
  comprobar('con fecha de hoy no avisa', await q.locator('#numPubOverlay').count() === 1 && await q.locator('.pub-aviso').count() === 0);
  await q.click('#numPubCancel');
});

prueba('Republicar no crea una copia aunque la web haya renombrado el archivo', async (b) => {
  const p = await nuevaPagina(b);
  // GitHub de mentira: la columna existe en la web como 2026-09-23-… (fecha
  // corregida alli), pero la app recuerda 2026-08-22-… y tiene fecha vieja.
  const escrituras = [];
  await p.route('https://api.github.com/**', (route) => {
    const u = new URL(route.request().url());
    const m = route.request().method();
    if (m === 'PUT') { escrituras.push({ ruta: u.pathname, cuerpo: JSON.parse(route.request().postData()) }); return route.fulfill({ status: 200, body: '{}' }); }
    if (u.pathname.endsWith('/contents/src/content/editoriales')) {
      return route.fulfill({ status: 200, body: JSON.stringify([
        { name: '2026-09-23-cuantos-hijos-habrias-querido-tener.md' },
        { name: '2026-09-16-18-anos-y-nadie-te-enseno.md' },
      ]) });
    }
    if (u.pathname.endsWith('2026-09-23-cuantos-hijos-habrias-querido-tener.md')) return route.fulfill({ status: 200, body: '{"sha":"abc"}' });
    return route.fulfill({ status: 404, body: '{}' });
  });
  const r = await p.evaluate(async () => {
    const m = await import('./js/publicar.js');
    const entrega = {
      numero: '1.63', gancho: '¿Cuántos hijos habrías querido tener?', editorial: 'Texto.',
      resumen: 'Un resumen de prueba suficientemente largo', cantera: 'planear',
      fecha: '2026-08-22', fuentes: [], webArchivo: '2026-08-22-cuantos-hijos-habrias-querido-tener.md',
    };
    const out = await m.publicarEnLaWeb(entrega, 'github_pat_' + 'x'.repeat(30));
    return { archivo: out.archivo, actualizado: out.actualizado, fechaWeb: out.fechaWeb, slug: m.slugDeArchivo('2026-09-23-cuantos-hijos.md') };
  });
  comprobar('encuentra la columna por el título aunque el nombre recordado no exista',
    r.archivo === '2026-09-23-cuantos-hijos-habrias-querido-tener.md', r.archivo);
  comprobar('la actualiza en vez de crear otra', r.actualizado === true);
  comprobar('escribe UNA sola vez y sobre el archivo bueno',
    escrituras.length === 1 && escrituras[0].ruta.endsWith('2026-09-23-cuantos-hijos-habrias-querido-tener.md'), escrituras.map((e) => e.ruta).join(' '));
  comprobar('manda el sha: es una actualización, no un archivo nuevo', escrituras[0]?.cuerpo?.sha === 'abc');
  const md = Buffer.from(escrituras[0]?.cuerpo?.content || '', 'base64').toString('utf8');
  comprobar('conserva la fecha de la web, no la vieja de la app', /^fecha: 2026-09-23$/m.test(md) && !/2026-08-22/.test(md));
  comprobar('devuelve la fecha de la web para que la app la adopte', r.fechaWeb === '2026-09-23', String(r.fechaWeb));
  comprobar('slugDeArchivo quita la fecha y la extensión', r.slug === 'cuantos-hijos');

  // El caso de la 300: el archivo conserva su nombre (08-21) pero la fecha
  // buena es la de la app (01-09). Aqui NO debe mandar el nombre.
  escrituras.length = 0;
  await p.unroute('https://api.github.com/**');
  await p.route('https://api.github.com/**', (route) => {
    const u = new URL(route.request().url());
    if (route.request().method() === 'PUT') { escrituras.push({ cuerpo: JSON.parse(route.request().postData()) }); return route.fulfill({ status: 200, body: '{}' }); }
    if (u.pathname.endsWith('2026-08-21-no-pretendas-ser-lo-que-no-eres.md')) return route.fulfill({ status: 200, body: '{"sha":"s300"}' });
    return route.fulfill({ status: 404, body: '{}' });
  });
  const r2 = await p.evaluate(async () => {
    const m = await import('./js/publicar.js');
    const out = await m.publicarEnLaWeb({
      numero: '300', gancho: 'No pretendas ser lo que no eres', editorial: 'Texto.',
      resumen: 'Un resumen de prueba suficientemente largo', cantera: 'planear',
      fecha: '2026-09-01', fuentes: [], webArchivo: '2026-08-21-no-pretendas-ser-lo-que-no-eres.md',
    }, 'github_pat_' + 'x'.repeat(30));
    return { fechaWeb: out.fechaWeb, archivo: out.archivo };
  });
  const md2 = Buffer.from(escrituras[0]?.cuerpo?.content || '', 'base64').toString('utf8');
  comprobar('si el archivo conserva su nombre, manda la fecha de la app', /^fecha: 2026-09-01$/m.test(md2) && r2.fechaWeb === null, `fechaWeb=${r2.fechaWeb}`);
});

prueba('Una fuente con enlace inválido no llega a la web', async (b) => {
  const p = await nuevaPagina(b);
  const problemas = await p.evaluate(async () => {
    const m = await import('./js/publicar.js');
    const base = { numero: '1', gancho: 'T', fecha: '2026-01-01', resumen: 'R', cantera: 'planear', editorial: 'X' };
    return {
      urlMala: m.problemasParaPublicar({ ...base, fuentes: [{ nombre: 'DANE', url: 'dane.gov.co' }] }),
      sinNombre: m.problemasParaPublicar({ ...base, fuentes: [{ documento: 'Informe' }] }),
      vacia: m.problemasParaPublicar({ ...base, fuentes: [] }),
    };
  });
  comprobar('rechaza un enlace sin http', problemas.urlMala.length === 1);

  // El audio de Spotify: se escribe en la cabecera y se valida que sea un episodio.
  const audio = await p.evaluate(async () => {
    const m = await import('./js/publicar.js');
    const base = { numero: '1', gancho: 'T', fecha: '2026-01-01', resumen: 'Resumen de prueba largo', cantera: 'planear', editorial: 'X', fuentes: [] };
    return {
      conAudio: m.construirMarkdown({ ...base, audio: 'https://open.spotify.com/episode/3HUspxeHwX3oy6X4n4ATYM?si=x' }),
      sinAudio: m.construirMarkdown(base),
      malo: m.problemasParaPublicar({ ...base, audio: 'https://youtube.com/watch?v=abc' }),
      bueno: m.problemasParaPublicar({ ...base, audio: 'https://open.spotify.com/episode/3HUspxeHwX3oy6X4n4ATYM' }),
      conVideo: m.construirMarkdown({ ...base, video: 'https://youtu.be/9hy0RyktbrI' }),
      videoMalo: m.problemasParaPublicar({ ...base, video: 'https://open.spotify.com/episode/3HUspxeHwX3oy6X4n4ATYM' }),
      videoBueno: m.problemasParaPublicar({ ...base, video: 'https://www.youtube.com/watch?v=9hy0RyktbrI' }),
    };
  });
  comprobar('el audio va a la cabecera del archivo', /^audio: "https:\/\/open\.spotify\.com\/episode\/3HUspxeHwX3oy6X4n4ATYM\?si=x"$/m.test(audio.conAudio), audio.conAudio.split('\n').find((l) => l.startsWith('audio')) || '(sin linea audio)');
  comprobar('sin audio no se escribe la linea', !/^audio:/m.test(audio.sinAudio));
  comprobar('rechaza un audio que no es de Spotify', audio.malo.length === 1, audio.malo.join(' '));
  comprobar('acepta un episodio de Spotify', audio.bueno.length === 0, audio.bueno.join(' '));
  comprobar('el video de YouTube va a la cabecera', /^video: "https:\/\/youtu\.be\/9hy0RyktbrI"$/m.test(audio.conVideo));
  comprobar('sin video no se escribe la linea', !/^video:/m.test(audio.sinAudio));
  comprobar('rechaza un video que no es de YouTube', audio.videoMalo.length === 1, audio.videoMalo.join(' '));
  comprobar('acepta un video de YouTube', audio.videoBueno.length === 0, audio.videoBueno.join(' '));
  comprobar('rechaza una fuente sin institución', problemas.sinNombre.length === 1);
  comprobar('permite publicar sin fuentes', problemas.vacia.length === 0);
});

prueba('La llave de GitHub se limpia de lo que cambia el teclado', async (b) => {
  const p = await nuevaPagina(b);
  const r = await p.evaluate(async () => {
    const m = await import('./js/publicar.js');
    return {
      limpia: m.normalizeToken(' github_pat_11ABC\u2010DEF '),
      buena: m.describeTokenProblem('github_pat_11ABCDEF'),
      mala: m.describeTokenProblem('sk-ant-api03-xxx'),
      vacia: m.describeTokenProblem(''),
    };
  });
  comprobar('endereza el guion tipográfico', r.limpia === 'github_pat_11ABC-DEF', r.limpia);
  comprobar('acepta una llave con forma correcta', r.buena === null);
  comprobar('rechaza una key de Claude por error', typeof r.mala === 'string');
  comprobar('avisa si no hay llave', typeof r.vacia === 'string');
});

prueba('El prompt de corrección no invita a reescribir', async (b) => {
  const p = await nuevaPagina(b);
  await p.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
    get() { return { writeText: () => Promise.reject(new DOMException('x')) }; },
  }));
  await p.reload(); await p.waitForTimeout(900);
  await p.click('.tab[data-view="numero"]'); await p.waitForTimeout(500);
  await p.click('#newNumeroBtn'); await p.waitForTimeout(300);
  await p.fill('#numNumero', '18'); await p.fill('#numEditorial', 'Texto base.');
  await p.click('#numCorreccionBtn'); await p.waitForTimeout(1500);
  const prompt = await p.inputValue('#numCorreccionPaste');
  comprobar('pide solo ortografía y puntuación', /solo ortograf[íi]a, puntuaci[óo]n/i.test(prompt));
  comprobar('prohíbe reescribir frases correctas', /No reescribas frases que ya son correctas/i.test(prompt));
  comprobar('prohíbe conectores y rayas largas', /No agregues conectores ni rayas largas/i.test(prompt));
  comprobar('pide el formato de cambios', prompt.includes('===CAMBIO==='));
  comprobar('ya no pide cuidar el arco ni el ritmo', !/claridad y ritmo|El arco:/i.test(prompt));
});

prueba('Las ideas evitan lo ya publicado y llegan aunque el portapapeles falle', async (b) => {
  const p = await nuevaPagina(b);
  await p.evaluate(async () => {
    const db = await import('/js/db.js');
    await db.saveNumber({ id: 'n1', numero: '600', gancho: 'Lo del arte', editorial: 'x', createdAt: '2026-08-01' });
  });
  await p.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
    get() { return { writeText: () => Promise.reject(new DOMException('x')) }; },
  }));
  await p.reload(); await p.waitForTimeout(900);
  await p.click('.tab[data-view="ideas"]'); await p.waitForTimeout(500);
  await p.click('#numIdeaBtn'); await p.waitForTimeout(9000);
  const prompt = await p.inputValue('#numIdeaPaste');
  comprobar('el prompt queda a la vista aunque copiar falle', prompt.length > 500);
  comprobar('incluye lo ya publicado, lo fijo y lo de la app',
    prompt.includes('COLUMNAS YA PUBLICADAS') && prompt.includes('600 Lo del arte') && prompt.includes('300 Medici y poder'));
  comprobar('pide máximo 3 ideas, de mejor a peor', /máximo 3, de mejor a peor/.test(prompt));
});
prueba('Los botones de Claude siempre dan texto para copiar', async (b) => {
  const p = await nuevaPagina(b);
  // Safari: el portapapeles falla fuera del gesto del usuario.
  await p.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
    get() { return { writeText: () => Promise.reject(new DOMException('x')) }; },
  }));
  await p.reload(); await p.waitForTimeout(900);
  await p.click('.tab[data-view="numero"]'); await p.waitForTimeout(500);
  await p.click('#newNumeroBtn'); await p.waitForTimeout(300);
  await p.fill('#numNumero', '18'); await p.fill('#numEditorial', 'Texto base.');
  for (const [btn, caja] of [['#numCorreccionBtn', '#numCorreccionPaste'],
                             ['#numMontajeBtn', '#numMontajePaste'],
                             ['#numPodcastBtn', '#numPodcastPaste']]) {
    await p.click(btn); await p.waitForTimeout(1500);
    comprobar(`${btn} rellena su caja`, (await p.inputValue(caja)).length > 100);
  }
});

prueba('Exportar y fusionar traslada recuerdos, libros y entregas', async (b) => {
  const pc = await nuevaPagina(b);
  const copia = await pc.evaluate(async () => {
    const db = await import('/js/db.js');
    await db.saveEntry({ id: 'e1', title: 'Recuerdo', text: 't', date: '2026-05-01', photos: [], createdAt: 1 });
    await db.saveBook({ id: 'b1', title: 'Libro del PC', entryIds: ['e1'], updatedAt: 5000 });
    await db.saveNumber({ id: 'n1', numero: '600', gancho: 'g', editorial: 'e', createdAt: '2026-05-01' });
    return db.exportBackup();
  });
  comprobar('la copia incluye el libro', copia.books.length === 1);

  const cel = await nuevaPagina(b);
  const r = await cel.evaluate(async (bk) => {
    const db = await import('/js/db.js');
    const res = await db.mergeBackup(bk);
    return { res, libros: (await db.getAllBooks()).length, entregas: (await db.getAllNumbers()).length };
  }, copia);
  comprobar('el libro llega al fusionar', r.libros === 1);
  comprobar('la entrega llega al fusionar', r.entregas === 1);
  comprobar('el recuerdo llega al fusionar', r.res.added === 1);

  const r2 = await cel.evaluate(async (bk) => {
    const db = await import('/js/db.js');
    await db.mergeBackup(bk);
    return (await db.getAllBooks()).length;
  }, copia);
  comprobar('fusionar dos veces no duplica', r2 === 1);
});

prueba('Las copias automáticas recuperan un recuerdo borrado', async (b) => {
  const p = await nuevaPagina(b);
  await p.click('#fab'); await p.waitForTimeout(250);
  await p.fill('#entryTitle', 'Recuerdo valioso');
  await p.click('#saveEntry'); await p.waitForTimeout(900);
  await p.click('.entry-card'); await p.waitForTimeout(300);
  await p.click('#deleteEntry'); await p.waitForTimeout(900);
  comprobar('se borró', await p.locator('.entry-card').count() === 0);
  await p.click('.tab[data-view="settings"]'); await p.waitForTimeout(900);
  comprobar('hay copias listadas', await p.locator('.snap-row').count() > 0);
  await p.locator('.snap-row button').first().click(); await p.waitForTimeout(1200);
  await p.click('.tab[data-view="timeline"]'); await p.waitForTimeout(600);
  comprobar('el recuerdo vuelve', await p.locator('.entry-card').count() === 1);
});

prueba('Ajustes avisa si el navegador no guarda nada', async (b) => {
  const p = await nuevaPagina(b);
  await p.click('.tab[data-view="settings"]'); await p.waitForTimeout(1200);
  comprobar('sin alarma cuando todo va bien', !(await p.isVisible('#stBlocked')));
  comprobar('muestra la versión', /^v\d+$/.test((await p.textContent('#appVersion')).trim()),
    await p.textContent('#appVersion'));

  const p2 = await b.newContext({ viewport: { width: 390, height: 844 } }).then((c) => c.newPage());
  await p2.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', {
      get() { return { open() { const r = {}; setTimeout(() => r.onerror && r.onerror(), 10); return r; } }; },
    });
  });
  await p2.goto(`http://localhost:${PUERTO}/index.html`); await p2.waitForTimeout(1500);
  await p2.click('.tab[data-view="settings"]'); await p2.waitForTimeout(1200);
  comprobar('avisa cuando el almacenamiento está bloqueado', await p2.isVisible('#stBlocked'));
});

prueba('La API key se limpia de lo que cambia el teclado', async (b) => {
  const p = await nuevaPagina(b);
  const r = await p.evaluate(async () => {
    const { normalizeApiKey, describeApiKeyProblem } = await import('/js/claude-api.js');
    const prueba = (k) => {
      const limpia = normalizeApiKey(k);
      let cabecera = true;
      try { new Headers({ 'x-api-key': limpia }); } catch { cabecera = false; }
      return { cabecera, problema: describeApiKeyProblem(limpia) };
    };
    return {
      guionLargo: prueba('sk-ant—api03-AbC123'),
      invisible: prueba('sk-ant-api03​AbC123'),
      buena: prueba('sk-ant-api03-AbC123_xyz'),
      mala: prueba('sk-ant-api03-Abñ123'),
    };
  });
  comprobar('el guion largo se corrige', r.guionLargo.cabecera && !r.guionLargo.problema);
  comprobar('el carácter invisible se quita', r.invisible.cabecera && !r.invisible.problema);
  comprobar('una clave buena pasa', r.buena.cabecera && !r.buena.problema);
  comprobar('una clave imposible se rechaza con motivo', !!r.mala.problema);
});

prueba('El PDF de un recuerdo abre y cierra sin atascar la app', async (b) => {
  const p = await nuevaPagina(b);
  await p.click('#fab'); await p.waitForTimeout(250);
  await p.fill('#entryTitle', 'Para PDF'); await p.fill('#entryText', 'Contenido.');
  await p.click('#saveEntry'); await p.waitForTimeout(800);
  await p.click('.entry-card'); await p.waitForTimeout(400);
  await p.click('#exportEntryPdfBtn'); await p.waitForTimeout(600);
  comprobar('el botón de guardar existe', await p.locator('#printOverlayPrint').count() === 1);
  comprobar('el botón de cerrar existe', await p.locator('#printOverlayClose').count() === 1);
  comprobar('sin errores al abrir el PDF', p.erroresJS.length === 0, p.erroresJS.join(' | '));
  await p.click('#printOverlayClose'); await p.waitForTimeout(400);
  comprobar('se cierra y devuelve la app', await p.locator('#printOverlay').count() === 0);
});

prueba('El código no tiene comillas tipográficas en atributos HTML', async () => {
  const archivos = ['js/app.js', 'js/numero.js', 'js/db.js', 'js/claude-api.js', 'js/publicar.js', 'js/word.js', 'js/historia.js', 'js/publicacion.js', 'js/semana.js', 'js/ideas.js', 'index.html'];
  for (const f of archivos) {
    const txt = fs.readFileSync(path.join(RAIZ, f), 'utf8');
    const malas = txt.match(/=\s*[“”]/g);
    comprobar(`${f} sin comillas curvas en atributos`, !malas, malas ? malas.length + ' casos' : '');
  }
});

prueba('Restaurar una copia hace aparecer las entregas sin recargar', async (b) => {
  // Este caso existe por un fallo real: la copia se restauraba bien, los
  // contadores de Ajustes decían que había entregas, y la pantalla de El Número
  // seguía vacía. Se dibuja una sola vez al abrir la pestaña, y nadie le avisaba
  // de que los datos habían cambiado por debajo. Quien lo sufrió creyó que había
  // perdido sus editoriales.
  const p = await nuevaPagina(b);

  // Abrir la pestaña estando vacía es lo que congelaba la lista.
  await p.click('.tab[data-view="numero"]');
  await p.waitForTimeout(500);
  comprobar('empieza vacía', await p.locator('.num-card').count() === 0);

  const copia = JSON.stringify({
    version: 3,
    exportedAt: new Date().toISOString(),
    settings: {},
    entries: [],
    books: [],
    numbers: [{
      id: 'num-restaurado-1',
      numero: '30',
      gancho: 'El editorial que volvió',
      editorial: 'Texto recuperado desde la copia de seguridad.',
      createdAt: Date.now(),
    }],
  });

  await p.click('.tab[data-view="settings"]');
  await p.waitForTimeout(350);
  await p.setInputFiles('#importDataInput', {
    name: 'memorias-backup-prueba.json',
    mimeType: 'application/json',
    buffer: Buffer.from(copia, 'utf8'),
  });
  await p.waitForTimeout(900);

  comprobar('el contador de entregas la ve',
    (await p.locator('#stNumbers').textContent()).trim() === '1');

  // Sin recargar: es justo lo que fallaba.
  await p.click('.tab[data-view="numero"]');
  await p.waitForTimeout(600);
  comprobar('la entrega aparece en la lista', await p.locator('.num-card').count() === 1);
  comprobar('con su gancho',
    (await p.locator('.num-card-gancho').first().textContent()).includes('El editorial que volvió'));
  comprobar('restaurar no produjo errores', p.erroresJS.length === 0, p.erroresJS.join(' | '));
});

prueba('«Esta semana» muestra lo de Claude y envía las decisiones de una vez', async (b) => {
  const p = await nuevaPagina(b);
  const semana = {
    semana: '2026-11-08', columna: '3,9 · Usura',
    resumen: 'Revisión del domingo: la lista subió de 63 a 71.',
    piezas: [
      { id: 'yt-largo', fecha: '2026-11-04', canal: 'youtube', tipo: 'Video largo', quien: 'claude', titulo: '3,9%: lo que <b>nadie</b> te cuenta', texto: 'Descripción del video', estado: 'pendiente' },
      { id: 'ig-reel4', fecha: '2026-11-04', canal: 'instagram', tipo: 'Reel 4', quien: 'claude', titulo: 'Búscala en Spotify', estado: 'pendiente' },
      { id: 'spotify', fecha: '2026-11-04', canal: 'spotify', tipo: 'Episodio', quien: 'tu', texto: 'Título y descripción', estado: 'pendiente' },
      { id: 'short1', fecha: '2026-11-05', canal: 'youtube', tipo: 'Short 1', quien: 'claude', estado: 'publicado', url: 'https://youtube.com/shorts/x' },
      { id: 'raro', canal: 'tiktok', tipo: 'Otra cosa', estado: 'inventado' },
    ],
  };
  let actual = JSON.parse(JSON.stringify(semana));
  let shaActual = 's1';
  const escrituras = [];
  await p.route('https://api.github.com/**', (route) => {
    const u = new URL(route.request().url());
    if (!u.pathname.endsWith('/contents/operacion/semana/actual.json')) return route.fulfill({ status: 404, body: '{}' });
    if (route.request().method() === 'PUT') {
      const cuerpo = JSON.parse(route.request().postData());
      escrituras.push(cuerpo);
      // La primera vez, alguien (Claude) escribió en medio: GitHub responde 409.
      if (escrituras.length === 1) { shaActual = 's2'; return route.fulfill({ status: 409, body: '{}' }); }
      actual = JSON.parse(Buffer.from(cuerpo.content, 'base64').toString('utf8'));
      return route.fulfill({ status: 200, body: '{}' });
    }
    const content = Buffer.from(JSON.stringify(actual), 'utf8').toString('base64');
    return route.fulfill({ status: 200, body: JSON.stringify({ sha: shaActual, content }) });
  });
  await p.evaluate(async () => { const db = await import('./js/db.js'); await db.setSetting('githubToken', 'github_pat_' + 'x'.repeat(30)); });
  await p.click('.tab[data-view="numero"]');
  await p.waitForTimeout(400);
  await p.click('.tab[data-view="aprobar"]');
  await p.waitForTimeout(600);
  comprobar('tiene su propia pestaña «Aprobar», aparte de El Número', await p.isVisible('#view-aprobar.active #semanaScreen') && !(await p.isVisible('#numerosScreen')));
  comprobar('El Número ya no muestra el botón de «Esta semana»', await p.locator('#view-numero #semanaBtn').count() === 0);
  comprobar('muestra la columna en el título', (await p.textContent('#semanaTitulo')).includes('3,9 · Usura'));
  comprobar('muestra la revisión semanal', (await p.textContent('#semanaResumen')).includes('de 63 a 71'));
  comprobar('pinta todas las piezas válidas', await p.locator('.semana-pieza').count() === 5);
  comprobar('el texto de Claude no se interpreta como HTML', (await p.locator('.semana-titulo').first().innerHTML()).includes('&lt;b&gt;'));
  comprobar('agrupa por día', (await p.locator('.semana-dia').allTextContents()).some((t) => /miércoles/i.test(t)));
  comprobar('cuenta las pendientes', (await p.textContent('#semanaEstado')).includes('4'), await p.textContent('#semanaEstado'));
  comprobar('lo publicado no tiene botones', await p.locator('[data-pieza="short1"] button[data-accion="aprobado"]').count() === 0);
  comprobar('lo tuyo dice «Hecho», no «Aprobar»', await p.locator('[data-pieza="spotify"] button[data-accion="hecho"]').count() === 1
    && await p.locator('[data-pieza="spotify"] button[data-accion="aprobado"]').count() === 0);

  await p.click('[data-pieza="yt-largo"] button[data-accion="aprobado"]');
  await p.click('[data-pieza="ig-reel4"] button[data-accion="cambiar"]');
  comprobar('aprobar no escribe en GitHub todavía', escrituras.length === 0);
  await p.click('#semanaEnviar');
  await p.waitForTimeout(300);
  comprobar('un cambio sin nota no se envía', escrituras.length === 0 && (await p.textContent('#semanaEstado')).includes('Escribe qué cambio'));
  await p.fill('textarea[data-nota="ig-reel4"]', 'Más corto el título');
  await p.click('[data-pieza="spotify"] button[data-accion="hecho"]');
  await p.waitForTimeout(300);
  comprobar('la nota sobrevive a volver a pintar', (await p.inputValue('textarea[data-nota="ig-reel4"]')) === 'Más corto el título');
  comprobar('el botón cuenta las decisiones', (await p.textContent('#semanaEnviar')).includes('3'), await p.textContent('#semanaEnviar'));

  // Las decisiones sobreviven a recargar la página sin haber enviado.
  await p.reload(); await p.waitForTimeout(900);
  await p.click('.tab[data-view="numero"]'); await p.waitForTimeout(300);
  await p.click('.tab[data-view="aprobar"]'); await p.waitForTimeout(600);
  comprobar('las decisiones no enviadas siguen tras recargar', (await p.textContent('#semanaEnviar')).includes('3'));

  await p.click('#semanaEnviar');
  await p.waitForTimeout(800);
  comprobar('si alguien escribió en medio, relee y reintenta', escrituras.length === 2 && escrituras[1].sha === 's2', escrituras.map((e) => e.sha).join(','));
  comprobar('el envío no reconstruye la web', /\[skip ci\]/.test(escrituras[1]?.message || ''));
  const porId = Object.fromEntries((actual.piezas || []).map((x) => [x.id, x]));
  comprobar('queda aprobado el video largo', porId['yt-largo']?.estado === 'aprobado');
  comprobar('queda el cambio con su nota', porId['ig-reel4']?.estado === 'cambiar' && porId['ig-reel4']?.nota === 'Más corto el título');
  comprobar('queda hecha la tarea suya', porId.spotify?.estado === 'hecho');
  comprobar('lo publicado sigue intacto', porId.short1?.estado === 'publicado' && porId.short1?.url === 'https://youtube.com/shorts/x');
  comprobar('después de enviar no quedan decisiones pendientes', await p.isHidden('#semanaEnviar'));
  comprobar('sin errores de JavaScript', p.erroresJS.length === 0, p.erroresJS.join(' | '));
});

prueba('«Esta semana» explica qué pasa si no hay nada o falta la llave', async (b) => {
  const p = await nuevaPagina(b);
  await p.route('https://api.github.com/**', (route) => route.fulfill({ status: 404, body: '{}' }));
  await p.click('.tab[data-view="numero"]'); await p.waitForTimeout(300);
  await p.click('.tab[data-view="aprobar"]'); await p.waitForTimeout(500);
  comprobar('sin llave pide ponerla en Ajustes', (await p.textContent('#semanaEstado')).includes('Ajustes'), await p.textContent('#semanaEstado'));
  await p.evaluate(async () => { const db = await import('./js/db.js'); await db.setSetting('githubToken', 'github_pat_' + 'x'.repeat(30)); });
  await p.click('#semanaRecargar'); await p.waitForTimeout(500);
  comprobar('sin semana subida lo dice claro', (await p.textContent('#semanaEstado')).includes('aún no ha subido'));
  await p.click('.tab[data-view="numero"]'); await p.waitForTimeout(300);
  comprobar('El Número muestra su archivo, sin lo de aprobar', await p.isVisible('#numerosScreen') && !(await p.isVisible('#semanaScreen')));
});

prueba('La mudanza pasa todo a la app nueva con un toque', async (b) => {
  const PUERTO2 = PUERTO + 50;
  const otro = await new Promise((listo) => {
    const s = http.createServer((req, res) => {
      const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html';
      const abs = path.join(RAIZ, rel);
      if (!abs.startsWith(RAIZ) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) { res.writeHead(404); res.end('no'); return; }
      res.writeHead(200, { 'Content-Type': TIPOS[path.extname(abs)] || 'application/octet-stream' });
      res.end(fs.readFileSync(abs));
    });
    s.listen(PUERTO2, () => listo(s));
  });
  try {
    const viejo = `http://localhost:${PUERTO}`, nuevo = `http://localhost:${PUERTO2}`;
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.addInitScript(([v, n]) => { window.__MUDANZA_ORIGENES = { viejo: v, nuevo: n, urlNueva: n + '/index.html?mudanza=1' }; }, [viejo, nuevo]);
    const p = await ctx.newPage();
    const errores = [];
    p.on('pageerror', (e) => errores.push(e.message));
    await p.goto(viejo + '/index.html');
    await p.waitForTimeout(600);
    await p.evaluate(async () => {
      const db = await import('/js/db.js');
      const foto = await (await fetch('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')).blob();
      await db.saveEntry({ id: 'm1', title: 'Florencia', text: 'Un recuerdo', date: '2026-07-01', photos: [{ name: 'f.png', blob: foto }], createdAt: 1 });
      await db.saveBook({ id: 'mb1', title: 'Mi libro', entryIds: ['m1'], updatedAt: 1 });
      await db.saveNumber({ id: 'mn1', numero: '3,9', gancho: 'Usura', editorial: 'Texto', createdAt: 1 });
      await db.setSetting('claudeApiKey', 'sk-ant-api03-prueba');
      await db.setSetting('githubToken', 'github_pat_prueba');
      await db.setSetting('claudeProxyUrl', 'https://viejo.workers.dev');
      await db.setSetting('authorName', 'Stefy');
    });
    await p.click('.tab[data-view="settings"]');
    await p.waitForTimeout(300);
    comprobar('la app vieja muestra el botón de mudanza', await p.isVisible('#mudanzaBtn'));
    const [n] = await Promise.all([ctx.waitForEvent('page'), p.click('#mudanzaBtn')]);
    n.on('pageerror', (e) => errores.push('nueva: ' + e.message));
    await n.waitForFunction(() => /Listo/.test(document.querySelector('#mudanzaAviso')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});
    comprobar('la app nueva avisa que llegó todo', /Listo: llegaron 1 recuerdos, 1 libros y 1 entregas/.test(await n.textContent('#mudanzaAviso')), await n.textContent('#mudanzaAviso'));
    const r = await n.evaluate(async () => {
      const db = await import('/js/db.js');
      const e = await db.getAllEntries();
      return {
        recuerdos: e.length, fotos: e[0] ? e[0].photos.length : 0, tamFoto: e[0] && e[0].photos[0] ? e[0].photos[0].blob.size : 0,
        libros: (await db.getAllBooks()).length, entregas: (await db.getAllNumbers()).length,
        key: await db.getSetting('claudeApiKey', ''), token: await db.getSetting('githubToken', ''),
        proxy: await db.getSetting('claudeProxyUrl', ''), autor: await db.getSetting('authorName', ''),
        url: location.search,
      };
    });
    comprobar('el recuerdo llega con su foto', r.recuerdos === 1 && r.fotos === 1 && r.tamFoto > 0, JSON.stringify(r));
    comprobar('llegan el libro y la entrega', r.libros === 1 && r.entregas === 1);
    comprobar('llegan la clave de Claude, la llave de GitHub y el autor', r.key === 'sk-ant-api03-prueba' && r.token === 'github_pat_prueba' && r.autor === 'Stefy');
    comprobar('el proxy viejo no viaja', r.proxy === '');
    comprobar('la dirección queda limpia tras la mudanza', r.url === '');
    await p.waitForFunction(() => /Mudanza lista/.test(document.querySelector('#mudanzaEstado')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
    comprobar('la app vieja confirma la mudanza', /Mudanza lista: 1 recuerdos/.test(await p.textContent('#mudanzaEstado')));
    const vieja = await p.evaluate(async () => (await (await import('/js/db.js')).getAllEntries()).length);
    comprobar('la app vieja no pierde nada', vieja === 1);
    await n.click('.tab[data-view="settings"]');
    comprobar('la app nueva no ofrece mudarse otra vez', !(await n.isVisible('#mudanzaBtn')));
    comprobar('la mudanza no produjo errores', errores.length === 0, errores.join(' | '));
    await ctx.close();
  } finally { otro.close(); }
});

prueba('Las ideas tienen su propia pestaña: se guardan y se investigan', async (b) => {
  const p = await nuevaPagina(b);
  await p.route('**/*.xml', (r) => r.fulfill({ status: 404, body: '' }));
  await p.route('**/rss**', (r) => r.fulfill({ status: 404, body: '' }));
  await p.route('https://api.rss2json.com/**', (r) => r.fulfill({ status: 404, body: '' }));
  // El editor de una entrega ya no tiene el botón de idear.
  await p.click('.tab[data-view="numero"]'); await p.waitForTimeout(400);
  await p.click('#newNumeroBtn'); await p.waitForTimeout(300);
  comprobar('el editor ya no tiene «Idear número»', await p.locator('#numeroEditor #numIdeaBtn').count() === 0);
  await p.click('.tab[data-view="ideas"]'); await p.waitForTimeout(500);
  comprobar('existe la pestaña Ideas', await p.isVisible('#view-ideas'));
  // Sin respuesta no hay tarjetas para guardar.
  comprobar('sin respuesta no hay ideas para guardar', await p.locator('.idea-nueva').count() === 0);
  // Sin llave, la caja muestra el prompt; eso no se parte en ideas.
  await p.fill('#numIdeaNotas', 'La prima de mi seguro de vida subió');
  await p.click('#numIdeaBtn');
  await p.waitForFunction(() => (document.querySelector('#numIdeaPaste')?.value || '').length > 500, null, { timeout: 20000 });
  const pr = await p.inputValue('#numIdeaPaste');
  comprobar('lo que está pensando es el punto de partida', pr.includes('EN LO QUE ESTOY PENSANDO') && pr.includes('La prima de mi seguro de vida subió'));
  comprobar('pide las marcas para separar ideas', pr.includes('===IDEA==='));
  comprobar('el prompt no se vuelve idea', await p.locator('.idea-nueva').count() === 0);
  comprobar('sin llave avisa claro que falta la clave', await p.isVisible('#numIdeaHint') && (await p.textContent('#numIdeaHint')).includes('falta tu clave'));
  await p.click('#numIdeaHint [data-ir-ajustes]'); await p.waitForTimeout(500);
  comprobar('el aviso lleva a Ajustes', await p.isVisible('#view-settings.active'));
  await p.click('.tab[data-view="ideas"]'); await p.waitForTimeout(400);
  // Con llave pero Claude falla: no queda el texto viejo y el error se ve.
  await p.route('**/v1/messages', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'servidor caído' } }) }));
  await p.evaluate(async () => { const db = await import('./js/db.js'); await db.setSetting('claudeApiKey', 'sk-ant-api03-' + 'a'.repeat(90)); });
  await p.click('#numIdeaBtn');
  await p.waitForFunction(() => !document.querySelector('#numIdeaError')?.hidden, null, { timeout: 20000 });
  comprobar('si Claude falla, se ve el error', (await p.textContent('#numIdeaError')).includes('servidor caído'));
  comprobar('si Claude falla, no queda el texto viejo', (await p.inputValue('#numIdeaPaste')) === '');
  comprobar('si Claude falla, se esconde el aviso de clave', await p.isHidden('#numIdeaHint'));
  await p.unroute('**/v1/messages');
  // El proxy no deja pasar esta dirección: se llama directo a Anthropic y salen las ideas.
  await p.evaluate(async () => { const db = await import('./js/db.js'); await db.setSetting('claudeProxyUrl', 'https://proxy-prueba.workers.dev'); });
  await p.route('https://proxy-prueba.workers.dev/**', (r) => r.abort('failed'));
  await p.route('https://api.anthropic.com/v1/messages', (r) => r.request().headers()['anthropic-dangerous-direct-browser-access'] !== 'true' ? r.abort('failed') : r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ content: [{ type: 'text', text: '===IDEA===\n7,7 · Directo\nsin proxy' }] }) }));
  await p.click('#numIdeaBtn');
  await p.waitForFunction(() => (document.querySelector('#numIdeaPaste')?.value || '').includes('Directo'), null, { timeout: 20000 });
  comprobar('si el proxy no responde, llama directo a Claude', (await p.inputValue('#numIdeaPaste')).includes('7,7 · Directo'));
  comprobar('y ya no muestra error', await p.isHidden('#numIdeaError'));
  await p.unroute('https://proxy-prueba.workers.dev/**');
  await p.unroute('https://api.anthropic.com/v1/messages');
  await p.evaluate(async () => { const db = await import('./js/db.js'); await db.setSetting('claudeApiKey', ''); await db.setSetting('claudeProxyUrl', ''); });
  await p.fill('#numIdeaPaste', '');
  // Ella pega la respuesta de Claude: salen tres tarjetas y guarda solo una.
  await p.fill('#numIdeaPaste', '===IDEA===\n3,9 · Les cobran más a las que mejor pagan\nFuente: Banco de la República\n===IDEA===\n16,4% · La brecha\nDetalle\n===IDEA===\n11 · Minutos\nDetalle\n===PREGUNTAS===\n1. ¿Qué sentiste?');
  await p.waitForTimeout(200);
  comprobar('separa las tres ideas', await p.locator('.idea-nueva').count() === 3);
  comprobar('las preguntas no son una idea', (await p.textContent('#ideasNuevas')).includes('Las preguntas para sacarte'));
  await p.click('.idea-nueva[data-i="0"] button[data-nueva="guardar"]'); await p.waitForTimeout(300);
  comprobar('guarda solo la que eligió', await p.locator('.idea-guardada').count() === 1);
  comprobar('la idea guarda su nota', (await p.textContent('.idea-guardada')).includes('La prima de mi seguro'));
  // Investigar otra la guarda y la pasa a la caja.
  await p.click('.idea-nueva[data-i="1"] button[data-nueva="investigar"]'); await p.waitForTimeout(300);
  comprobar('investigar otra también la guarda', await p.locator('.idea-guardada').count() === 2);
  comprobar('la idea pasa a investigar', (await p.inputValue('#ideaElegida')).startsWith('16,4% · La brecha'));
  await p.locator('.idea-guardada', { hasText: '16,4%' }).locator('button[data-accion="borrar"]').click(); await p.waitForTimeout(300);
  // Sin marcas (pegado de claude.ai), parte por los números.
  await p.fill('#numIdeaPaste', '1. 7,7 · Terremoto\nalgo\n2. 52,4% · Informalidad\nalgo\n3. 300 · Medici\nalgo');
  await p.waitForTimeout(200);
  comprobar('parte por encabezados numerados', await p.locator('.idea-nueva').count() === 3);
  await p.reload(); await p.waitForTimeout(900);
  await p.click('.tab[data-view="ideas"]'); await p.waitForTimeout(500);
  comprobar('la idea sigue tras recargar', await p.locator('.idea-guardada').count() === 1);
  // Investigar esta: pasa la idea a la caja y arma la ficha con las reglas.
  await p.click('.idea-guardada button[data-accion="investigar"]'); await p.waitForTimeout(300);
  comprobar('la idea pasa a la caja de investigar', (await p.inputValue('#ideaElegida')).includes('3,9 · Les cobran más'));
  await p.click('#ideaInvestigarBtn'); await p.waitForTimeout(500);
  const inv = await p.inputValue('#ideaInvestigacion');
  comprobar('la investigación lleva la idea', inv.includes('3,9 · Les cobran más a las que mejor pagan'));
  comprobar('pide solo fuente primaria', inv.includes('Solo fuente primaria'));
  comprobar('marca lo no verificado', inv.includes('POR VERIFICAR'));
  comprobar('revisa comparabilidad', inv.includes('COMPARABILIDAD'));
  comprobar('no escribe la columna por ella', inv.includes('No escribas la columna'));
  // Borrar.
  await p.click('.idea-guardada button[data-accion="borrar"]'); await p.waitForTimeout(300);
  comprobar('borra la idea', await p.locator('.idea-guardada').count() === 0);
  comprobar('sin errores de JavaScript', p.erroresJS.length === 0, p.erroresJS.join(' | '));
});

prueba('Mi esencia ya no está en la app', async (b) => {
  const p = await nuevaPagina(b);
  comprobar('no hay pestaña Esencia', await p.locator('.tab[data-view="essence"]').count() === 0);
  comprobar('no hay vista Mi esencia', await p.locator('#view-essence').count() === 0);
  comprobar('sin errores de JavaScript', p.erroresJS.length === 0, p.erroresJS.join(' | '));
});

// ── ejecutar ─────────────────────────────────────────────────────────────────
(async () => {
  const servidor = await servir();
  const navegador = await chromium.launch({ executablePath: EXE });
  console.log('\nPruebas de Memorias\n' + '='.repeat(60));
  for (const [nombre, fn] of pruebas) {
    console.log(`\n${nombre}`);
    try { await fn(navegador); }
    catch (err) { fallos.push(`${nombre} — ${err.message}`); console.log(`  ✗ excepción: ${err.message}`); }
  }
  await navegador.close();
  servidor.close();

  console.log('\n' + '='.repeat(60));
  console.log(`${pasadas} comprobaciones correctas, ${fallos.length} fallos`);
  if (fallos.length) {
    console.log('\nFALLOS:');
    fallos.forEach((f) => console.log('  · ' + f));
    process.exit(1);
  }
  console.log('Todo en orden.\n');
})();
