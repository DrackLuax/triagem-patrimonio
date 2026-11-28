/* Triagem de Patrimônio — aplicativo web (PWA) que funciona offline no celular. */
(function () {
  'use strict';

  var VERSAO = '1.0.0';
  var CHAVE = {
    lista: 'triagem.lista.v1',
    registros: 'triagem.registros.v1',
    config: 'triagem.config.v1',
    operador: 'triagem.operador',
    aparelho: 'triagem.aparelho'
  };
  var FORMATOS_BARRA = ['code_128', 'code_39', 'code_93', 'codabar', 'ean_13', 'ean_8', 'itf', 'upc_a', 'upc_e', 'qr_code', 'data_matrix', 'pdf417'];
  var FORMATOS_ZXING = ['Code128', 'Code39', 'Code93', 'Codabar', 'EAN-13', 'EAN-8', 'ITF', 'UPC-A', 'UPC-E', 'QRCode', 'DataMatrix', 'PDF417'];

  // ------------------------------------------------------------------ estado
  var lista = new Map();      // código -> título
  var listaMeta = null;
  var registros = [];
  var cfg = { voz: true, som: true, vibrar: true, modo: 'auto', dupla: true, pausa: 1500 };
  var aparelho = '';

  var stream = null, track = null, wakeLock = null;
  var rodando = false, pausadoManual = false, pausaAte = 0, aguardandoConfirma = null;
  var detectorNativo = null, zxingPronto = false;
  var ocrWorker = null, ocrPronto = false, ocrOcupado = false;
  var pendenteOcr = null;      // {chave, t}
  var ultimoAnuncio = { codigo: null, t: 0 };
  var timerResultado = null;
  var audioCtx = null, vozPt = null;

  var $ = function (id) { return document.getElementById(id); };
  var video = $('video');
  var canvasRoi = document.createElement('canvas');
  var canvasBar = document.createElement('canvas');
  var ctxRoi = canvasRoi.getContext('2d', { willReadFrequently: true });
  var ctxBar = canvasBar.getContext('2d', { willReadFrequently: true });

  // ------------------------------------------------------------------ armazenamento
  function salvar(chave, valor) {
    try { localStorage.setItem(chave, JSON.stringify(valor)); return true; }
    catch (e) { toast('Não foi possível salvar no aparelho: ' + e.message); return false; }
  }
  function ler(chave, padrao) {
    try { var v = localStorage.getItem(chave); return v ? JSON.parse(v) : padrao; } catch (e) { return padrao; }
  }

  function carregarEstado() {
    var l = ler(CHAVE.lista, null);
    if (l && Array.isArray(l.itens)) {
      lista = new Map(l.itens);
      listaMeta = l.meta;
    }
    registros = ler(CHAVE.registros, []);
    var c = ler(CHAVE.config, null);
    if (c) for (var k in c) if (k in cfg) cfg[k] = c[k];
    aparelho = ler(CHAVE.aparelho, '');
    if (!aparelho) { aparelho = 'CEL-' + Math.random().toString(36).slice(2, 6).toUpperCase(); salvar(CHAVE.aparelho, aparelho); }
    $('operador').value = ler(CHAVE.operador, '');
  }

  // ------------------------------------------------------------------ lista
  function aplicarLista(texto, nome) {
    var r = Matcher.lerArquivoLista(texto, nome);
    if (!r.mapa.size) { toast('Nenhum número de patrimônio encontrado nesse arquivo.'); return; }
    lista = r.mapa;
    listaMeta = r.meta;
    listaMeta.carregada_em = new Date().toISOString();
    salvar(CHAVE.lista, { meta: listaMeta, itens: Array.from(lista.entries()) });
    var aviso = '';
    if (listaMeta.total_itens && listaMeta.total_itens !== lista.size) aviso = ' (o arquivo diz ' + listaMeta.total_itens + ' itens)';
    toast('Lista carregada: ' + lista.size + ' patrimônios' + aviso);
    atualizarInicio();
  }

  function atualizarInicio() {
    var temLista = lista.size > 0;
    $('passo-lista').classList.toggle('ok', temLista);
    $('lista-status').textContent = temLista
      ? lista.size.toLocaleString('pt-BR') + ' patrimônios na lista' + (listaMeta && listaMeta.origem ? ' · ' + listaMeta.origem : '')
      : 'Nenhuma lista carregada neste aparelho.';
    $('arq-lista-rotulo').textContent = temLista ? 'Trocar arquivo da lista' : 'Carregar arquivo da lista';
    $('btn-iniciar').disabled = !temLista;
    $('cont-total').textContent = lista.size;
    $('cfg-lista-info').textContent = temLista
      ? lista.size + ' patrimônios · arquivo: ' + (listaMeta.origem || '—') + (listaMeta.gerado_em ? ' · gerado em ' + dataBR(listaMeta.gerado_em) : '')
      : 'Nenhuma lista carregada.';
    atualizarContador();
  }

  // ------------------------------------------------------------------ registros
  function doadosLidos() {
    var s = new Set();
    for (var i = 0; i < registros.length; i++) if (registros[i].st === 'doado') s.add(registros[i].cod);
    return s;
  }
  function registrar(cod, st, fonte, conf, bruto) {
    var reg = { ts: new Date().toISOString(), bruto: String(bruto || '').replace(/\s+/g, ' ').trim().slice(0, 80), op: ($('operador').value || '').trim(), dev: aparelho, cod: cod, st: st, fonte: fonte,
                conf: !!conf, tit: lista.get(cod) || '' };
    registros.push(reg);
    salvar(CHAVE.registros, registros);
    atualizarContador();
    return reg;
  }
  function atualizarContador() {
    var n = 0;
    doadosLidos().forEach(function (c) { if (lista.has(c)) n++; });
    $('cont-doados').textContent = n;
  }

  // ------------------------------------------------------------------ avisos (som, voz, vibração)
  function prepararAudio() {
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch (e) { audioCtx = null; }
    if ('speechSynthesis' in window) {
      escolherVoz();
      // "destrava" a voz no iOS com uma fala vazia dentro do toque do usuário
      try { var u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } catch (e) { /* ok */ }
    }
  }
  function escolherVoz() {
    var vozes = speechSynthesis.getVoices();
    vozPt = vozes.find(function (v) { return /pt[-_]BR/i.test(v.lang); }) || vozes.find(function (v) { return /^pt/i.test(v.lang); }) || null;
  }
  if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = escolherVoz;

  function bipe(tipo) {
    if (!cfg.som || !audioCtx) return;
    var notas = tipo === 'doado' ? [[880, 0, .11], [1320, .13, .16]]
      : tipo === 'nao_doado' ? [[220, 0, .42]]
      : [[660, 0, .09], [660, .14, .09], [660, .28, .09]];
    var t0 = audioCtx.currentTime + .01;
    notas.forEach(function (n) {
      var o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = tipo === 'nao_doado' ? 'square' : 'sine';
      o.frequency.value = n[0];
      g.gain.setValueAtTime(0.0001, t0 + n[1]);
      g.gain.exponentialRampToValueAtTime(tipo === 'nao_doado' ? .25 : .5, t0 + n[1] + .015);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + n[1] + n[2]);
      o.connect(g).connect(audioCtx.destination);
      o.start(t0 + n[1]); o.stop(t0 + n[1] + n[2] + .02);
    });
  }
  function falar(texto) {
    if (!cfg.voz || !('speechSynthesis' in window)) return;
    try {
      speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(texto);
      u.lang = 'pt-BR'; u.rate = 1.1; u.volume = 1;
      if (vozPt) u.voice = vozPt;
      setTimeout(function () { speechSynthesis.speak(u); }, cfg.som ? 230 : 0);
    } catch (e) { /* sem voz */ }
  }
  function vibrar(tipo) {
    if (!cfg.vibrar || !navigator.vibrate) return;
    navigator.vibrate(tipo === 'doado' ? [80] : tipo === 'nao_doado' ? [260, 90, 260] : [60, 60, 60, 60, 60]);
  }

  // ------------------------------------------------------------------ resultado
  var ICONES = {
    doado: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    nao_doado: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/></svg>',
    confira: '<svg viewBox="0 0 24 24"><path d="M12 7v6M12 17h.01" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/></svg>'
  };
  var TEXTOS = {
    doado: { status: 'Patrimônio doado', destino: '→ Caminhão', fala: 'Patrimônio doado' },
    nao_doado: { status: 'Patrimônio não doado', destino: '→ Separar (fica)', fala: 'Patrimônio não doado' },
    confira: { status: 'Confira o número', destino: 'Leitura incompleta', fala: 'Conferir número' }
  };
  var NOME_FONTE = { barcode: 'código de barras', ocr: 'número impresso', manual: 'digitado' };

  function mostrarResultado(st, cod, fonte, extra) {
    var t = TEXTOS[st];
    var el = $('resultado');
    el.className = 'resultado ' + st;
    $('res-icone').innerHTML = ICONES[st];
    $('res-status').textContent = t.status;
    $('res-destino').textContent = t.destino;
    $('res-codigo').textContent = cod;
    $('res-titulo').textContent = lista.get(cod) || '';
    $('res-extra').textContent = (extra ? extra + ' · ' : '') + 'lido por ' + NOME_FONTE[fonte];
    $('res-acoes').hidden = st !== 'confira';
    el.hidden = false;

    var u = $('ultimo');
    u.className = 'ultimo ' + st;
    u.innerHTML = '';
    var b = document.createElement('b'); b.textContent = cod;
    var s = document.createElement('span'); s.textContent = st === 'doado' ? 'DOADO' : st === 'nao_doado' ? 'NÃO DOADO' : 'CONFERIR';
    var tt = document.createElement('span'); tt.className = 'u-titulo'; tt.textContent = lista.get(cod) || '';
    u.appendChild(b); u.appendChild(s); u.appendChild(tt);
    u.hidden = false;

    clearTimeout(timerResultado);
    if (st !== 'confira') timerResultado = setTimeout(esconderResultado, Math.max(700, cfg.pausa));
  }
  function esconderResultado() {
    $('resultado').hidden = true;
    clearTimeout(timerResultado);
  }

  function anunciar(st, cod, fonte, conf, bruto) {
    var agora = performance.now();
    ultimoAnuncio = { codigo: cod, t: agora };
    pausaAte = agora + cfg.pausa;
    var extra = '';
    if (st === 'doado') {
      var antes = registros.filter(function (r) { return r.cod === cod && r.st === 'doado'; });
      if (antes.length) {
        var a = antes[antes.length - 1];
        extra = 'Já conferido antes' + (a.op ? ' por ' + a.op : '') + ' às ' + horaBR(a.ts);
      }
    }
    if (st !== 'confira') registrar(cod, st, fonte, conf, bruto);
    mostrarResultado(st, cod, fonte, extra);
    bipe(st); vibrar(st); falar(TEXTOS[st].fala);
  }

  /** Recebe qualquer texto lido e decide o que fazer. */
  function processarLeitura(texto, fonte) {
    if (!texto || aguardandoConfirma) return;
    var r = Matcher.avaliar(texto, fonte, lista);
    if (r.status === 'nada') return;
    var agora = performance.now();

    if (fonte === 'ocr' && cfg.dupla) {
      var chave = r.status + ':' + r.codigo;
      if (!pendenteOcr || pendenteOcr.chave !== chave || agora - pendenteOcr.t > 3500) {
        pendenteOcr = { chave: chave, t: agora };
        dica('Lendo… ' + r.codigo);
        return;
      }
    }
    pendenteOcr = null;
    dica('');

    // Mesmo livro ainda na frente da câmera: não repete o aviso.
    if (fonte !== 'manual' && r.codigo === ultimoAnuncio.codigo && agora - ultimoAnuncio.t < 6000) return;

    if (r.status === 'confira') {
      aguardandoConfirma = { codigo: r.codigo, fonte: fonte, bruto: texto };
      ultimoAnuncio = { codigo: r.codigo, t: agora };
      mostrarResultado('confira', r.codigo, fonte, 'Veja se o número da plaqueta é este');
      bipe('confira'); vibrar('confira'); falar(TEXTOS.confira.fala);
      return;
    }
    anunciar(r.status, r.codigo, fonte, false, texto);
  }

  function dica(txt) {
    var d = $('leitura-dica');
    d.textContent = txt;
    d.classList.toggle('visivel', !!txt);
  }

  // ------------------------------------------------------------------ câmera
  async function abrirCamera() {
    prepararAudio();
    salvar(CHAVE.operador, ($('operador').value || '').trim());
    mostrarTela('tela-leitura');
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }
      });
    } catch (e) {
      toast(e && e.name === 'NotAllowedError' ? 'Permita o uso da câmera para continuar.' : 'Não foi possível abrir a câmera: ' + (e.message || e.name));
      mostrarTela('tela-inicio');
      return;
    }
    video.srcObject = stream;
    track = stream.getVideoTracks()[0];
    try { await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch (e) { /* nem todo aparelho aceita */ }
    try { await video.play(); } catch (e) { /* autoplay */ }
    var caps = track.getCapabilities ? track.getCapabilities() : {};
    $('btn-lanterna').hidden = !caps.torch;
    try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { wakeLock = null; }
    rodando = true;
    atualizarChipModo();
    loopBarras();
    loopOcr();
  }

  function fecharCamera() {
    rodando = false;
    if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
    stream = null; track = null;
    if (wakeLock) { try { wakeLock.release(); } catch (e) { /* ok */ } wakeLock = null; }
    esconderResultado();
    aguardandoConfirma = null;
    dica('');
  }

  function podeLer() {
    return rodando && !pausadoManual && !aguardandoConfirma && performance.now() >= pausaAte && video.readyState >= 2 && !document.hidden;
  }

  /** Recorta a área da moldura na imagem da câmera (considerando object-fit: cover). */
  function recorteGuia() {
    var vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return null;
    var W = video.clientWidth, H = video.clientHeight;
    var esc = Math.max(W / vw, H / vh);
    var ox = (W - vw * esc) / 2, oy = (H - vh * esc) / 2;
    var g = $('guia').getBoundingClientRect(), v = video.getBoundingClientRect();
    var folga = 0.12;
    var gx = g.left - v.left - g.width * folga, gy = g.top - v.top - g.height * folga;
    var gw = g.width * (1 + 2 * folga), gh = g.height * (1 + 2 * folga);
    var sx = Math.max(0, (gx - ox) / esc), sy = Math.max(0, (gy - oy) / esc);
    var sw = Math.min(vw - sx, gw / esc), sh = Math.min(vh - sy, gh / esc);
    return { sx: sx, sy: sy, sw: sw, sh: sh };
  }

  // ---- código de barras
  async function prepararBarras() {
    if ('BarcodeDetector' in window) {
      try {
        var sup = await BarcodeDetector.getSupportedFormats();
        var usar = FORMATOS_BARRA.filter(function (f) { return sup.indexOf(f) >= 0; });
        if (usar.length) detectorNativo = new BarcodeDetector({ formats: usar });
      } catch (e) { detectorNativo = null; }
    }
    if (window.ZXingWASM) {
      try {
        ZXingWASM.prepareZXingModule({
          overrides: { locateFile: function (p, prefixo) { return p.endsWith('.wasm') ? new URL('vendor/zxing/zxing_reader.wasm', location.href).href : prefixo + p; } },
          fireImmediately: true
        });
        zxingPronto = true;
      } catch (e) { zxingPronto = false; }
    }
  }

  async function lerBarrasUmaVez() {
    if (detectorNativo) {
      var achados = await detectorNativo.detect(video);
      for (var i = 0; i < achados.length; i++) if (achados[i].rawValue) return achados[i].rawValue;
      return null;
    }
    if (!zxingPronto) return null;
    var vw = video.videoWidth, vh = video.videoHeight;
    var esc = Math.min(1, 1280 / Math.max(vw, vh));
    canvasBar.width = Math.round(vw * esc); canvasBar.height = Math.round(vh * esc);
    ctxBar.drawImage(video, 0, 0, canvasBar.width, canvasBar.height);
    var img = ctxBar.getImageData(0, 0, canvasBar.width, canvasBar.height);
    var res = await ZXingWASM.readBarcodes(img, { formats: FORMATOS_ZXING, tryHarder: true, maxNumberOfSymbols: 1 });
    for (var j = 0; j < res.length; j++) if (res[j].isValid && res[j].text) return res[j].text;
    return null;
  }

  async function loopBarras() {
    while (rodando) {
      if (cfg.modo !== 'ocr' && podeLer() && (detectorNativo || zxingPronto)) {
        try {
          var txt = await lerBarrasUmaVez();
          if (txt && podeLer()) processarLeitura(txt, 'barcode');
        } catch (e) { /* quadro ruim: segue */ }
      }
      await espera(detectorNativo ? 90 : 140);
    }
  }

  // ---- número impresso (OCR)
  async function prepararOcr() {
    if (!window.Tesseract) { $('ocr-status').textContent = 'Leitor de texto indisponível: só código de barras.'; return; }
    try {
      var base = new URL('vendor/', location.href).href;
      ocrWorker = await Tesseract.createWorker('eng', 1, {
        workerPath: base + 'tesseract/worker.min.js',
        corePath: base + 'tesseract/',
        langPath: base + 'lang',
        gzip: true,
        workerBlobURL: false
      });
      await ocrWorker.setParameters({
        tessedit_pageseg_mode: '6',
        tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-/: ',
        preserve_interword_spaces: '1'
      });
      ocrPronto = true;
      $('ocr-status').textContent = 'Leitor de código de barras e de texto prontos.';
    } catch (e) {
      console.error(e);
      $('ocr-status').textContent = 'Leitor de texto não carregou (' + (e.message || e) + '). Código de barras continua funcionando.';
    }
  }

  function prepararImagemOcr() {
    var r = recorteGuia();
    if (!r || r.sw < 20 || r.sh < 10) return null;
    // Altura-alvo ~ 260 px: bom para o Tesseract e rápido no celular.
    var esc = Math.min(3, Math.max(0.5, 260 / r.sh));
    var w = Math.round(r.sw * esc), h = Math.round(r.sh * esc);
    canvasRoi.width = w; canvasRoi.height = h;
    ctxRoi.imageSmoothingQuality = 'high';
    ctxRoi.drawImage(video, r.sx, r.sy, r.sw, r.sh, 0, 0, w, h);
    // tons de cinza + realce de contraste
    var img = ctxRoi.getImageData(0, 0, w, h), d = img.data, min = 255, max = 0, i, y;
    for (i = 0; i < d.length; i += 4) {
      y = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0;
      d[i] = y; if (y < min) min = y; if (y > max) max = y;
    }
    var amp = Math.max(1, max - min);
    for (i = 0; i < d.length; i += 4) {
      y = ((d[i] - min) * 255 / amp) | 0;
      d[i] = d[i + 1] = d[i + 2] = y;
    }
    ctxRoi.putImageData(img, 0, 0);
    return canvasRoi;
  }

  async function loopOcr() {
    while (rodando) {
      if (cfg.modo !== 'barcode' && ocrPronto && !ocrOcupado && podeLer()) {
        var img = prepararImagemOcr();
        if (img) {
          ocrOcupado = true;
          try {
            var res = await ocrWorker.recognize(img);
            var texto = res && res.data ? res.data.text : '';
            if (podeLer()) processarLeitura(texto, 'ocr');
          } catch (e) { /* segue */ }
          ocrOcupado = false;
        }
      }
      await espera(60);
    }
  }

  function espera(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  async function alternarLanterna() {
    if (!track) return;
    var b = $('btn-lanterna'), ligar = b.getAttribute('aria-pressed') !== 'true';
    try { await track.applyConstraints({ advanced: [{ torch: ligar }] }); b.setAttribute('aria-pressed', String(ligar)); }
    catch (e) { toast('Este celular não permite ligar a lanterna pelo navegador.'); }
  }

  function atualizarChipModo() {
    var m = cfg.modo === 'barcode' ? 'Código de barras' : cfg.modo === 'ocr' ? 'Texto' : 'Auto';
    if (cfg.modo !== 'barcode' && !ocrPronto) m += ' · texto carregando';
    $('chip-modo').textContent = m;
    $('guia-texto').textContent = cfg.modo === 'barcode' ? 'Enquadre o código de barras'
      : cfg.modo === 'ocr' ? 'Enquadre o número do patrimônio' : 'Enquadre o número ou o código de barras';
  }

  // ------------------------------------------------------------------ relatório
  function renderRelatorio() {
    var doados = doadosLidos();
    var lidosNaLista = 0;
    doados.forEach(function (c) { if (lista.has(c)) lidosNaLista++; });
    var nao = new Set(), conf = 0;
    registros.forEach(function (r) { if (r.st === 'nao_doado') nao.add(r.cod); if (r.conf) conf++; });
    var total = lista.size;
    $('rel-doados').textContent = lidosNaLista;
    $('rel-total').textContent = total;
    $('rel-faltam').textContent = Math.max(0, total - lidosNaLista);
    $('rel-nao').textContent = nao.size;
    $('rel-confira').textContent = conf;
    $('rel-leituras').textContent = registros.length;
    $('rel-barra').style.width = total ? (100 * lidosNaLista / total).toFixed(1) + '%' : '0';
    var aparelhos = new Set(registros.map(function (r) { return r.dev; }));
    $('rel-origem').textContent = 'Registros de ' + aparelhos.size + ' celular(es) · este é o ' + aparelho;
    renderFaltam();
    var ul = $('lista-leituras');
    ul.innerHTML = '';
    var ult = registros.slice(-60).reverse();
    if (!ult.length) ul.appendChild(itemVazio('Nenhuma leitura ainda.'));
    ult.forEach(function (r) {
      var li = document.createElement('li');
      li.appendChild(span('cod', r.cod));
      li.appendChild(span('st ' + r.st, r.st === 'doado' ? 'DOADO' : 'NÃO DOADO'));
      li.appendChild(span('tit', horaBR(r.ts) + (r.op ? ' · ' + r.op : '') + (r.tit ? ' · ' + r.tit : '')));
      ul.appendChild(li);
    });
  }
  function faltando() {
    var doados = doadosLidos(), out = [];
    lista.forEach(function (tit, cod) { if (!doados.has(cod)) out.push([cod, tit]); });
    return out;
  }
  function renderFaltam() {
    var filtro = ($('busca-faltam').value || '').trim().toUpperCase();
    var ul = $('lista-faltam');
    ul.innerHTML = '';
    var itens = faltando().filter(function (x) { return !filtro || x[0].indexOf(filtro) >= 0 || (x[1] || '').toUpperCase().indexOf(filtro) >= 0; });
    if (!itens.length) ul.appendChild(itemVazio(lista.size ? 'Nada faltando.' : 'Carregue a lista primeiro.'));
    itens.slice(0, 300).forEach(function (x) {
      var li = document.createElement('li');
      li.appendChild(span('cod', x[0]));
      li.appendChild(span('tit', x[1] || ''));
      ul.appendChild(li);
    });
    if (itens.length > 300) ul.appendChild(itemVazio('… e mais ' + (itens.length - 300) + '. Use o filtro ou exporte o CSV.'));
  }
  function span(cls, txt) { var s = document.createElement('span'); s.className = cls; s.textContent = txt; return s; }
  function itemVazio(txt) { var li = document.createElement('li'); li.className = 'lista-vazia'; li.textContent = txt; return li; }

  // ---- CSV
  var COLUNAS = ['data_hora', 'operador', 'aparelho', 'patrimonio', 'resultado', 'fonte', 'conferido_manual', 'titulo', 'texto_lido'];
  function csvCampo(v) { v = String(v == null ? '' : v); return /[";\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
  function gerarCsv(linhas) { return '﻿' + linhas.map(function (l) { return l.map(csvCampo).join(';'); }).join('\r\n') + '\r\n'; }
  function lerCsv(txt) {
    var linhas = [], campo = '', linha = [], aspas = false;
    txt = txt.replace(/^﻿/, '');
    for (var i = 0; i < txt.length; i++) {
      var c = txt[i];
      if (aspas) {
        if (c === '"') { if (txt[i + 1] === '"') { campo += '"'; i++; } else aspas = false; }
        else campo += c;
      } else if (c === '"') aspas = true;
      else if (c === ';') { linha.push(campo); campo = ''; }
      else if (c === '\n') { linha.push(campo); linhas.push(linha); linha = []; campo = ''; }
      else if (c !== '\r') campo += c;
    }
    if (campo || linha.length) { linha.push(campo); linhas.push(linha); }
    return linhas;
  }
  function baixar(nome, conteudo) {
    var blob = new Blob([conteudo], { type: 'text/csv;charset=utf-8' });
    var arquivo = null;
    try { arquivo = new File([blob], nome, { type: 'text/csv' }); } catch (e) { arquivo = null; }
    if (arquivo && navigator.canShare && navigator.canShare({ files: [arquivo] })) {
      navigator.share({ files: [arquivo], title: nome }).catch(function () { baixarLink(nome, blob); });
      return;
    }
    baixarLink(nome, blob);
  }
  function baixarLink(nome, blob) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = nome;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  }
  function exportarRegistros() {
    if (!registros.length) { toast('Ainda não há leituras para exportar.'); return; }
    var linhas = [COLUNAS].concat(registros.map(function (r) {
      return [r.ts, r.op, r.dev, r.cod, r.st === 'doado' ? 'DOADO' : 'NAO DOADO', r.fonte, r.conf ? 'SIM' : '', r.tit, r.bruto || ''];
    }));
    baixar('triagem_' + aparelho + '_' + carimbo() + '.csv', gerarCsv(linhas));
  }
  function exportarFaltam() {
    var f = faltando();
    if (!f.length) { toast('Nada faltando.'); return; }
    baixar('faltam_' + carimbo() + '.csv', gerarCsv([['patrimonio', 'titulo']].concat(f)));
  }
  async function importarRegistros(arquivos) {
    var existentes = new Set(registros.map(chaveRegistro)), novos = 0;
    for (var a = 0; a < arquivos.length; a++) {
      var linhas = lerCsv(await arquivos[a].text());
      var cab = (linhas.shift() || []).map(function (c) { return c.trim().toLowerCase(); });
      var idx = {}; COLUNAS.forEach(function (c) { idx[c] = cab.indexOf(c); });
      if (idx.patrimonio < 0 || idx.resultado < 0) { toast(arquivos[a].name + ': não parece um CSV exportado por este app.'); continue; }
      linhas.forEach(function (l) {
        if (!l[idx.patrimonio]) return;
        var r = {
          ts: l[idx.data_hora] || '', op: l[idx.operador] || '', dev: l[idx.aparelho] || '?',
          cod: Matcher.normalizarCodigo(l[idx.patrimonio]),
          st: /^DOADO$/i.test((l[idx.resultado] || '').trim()) ? 'doado' : 'nao_doado',
          fonte: l[idx.fonte] || 'importado', conf: (l[idx.conferido_manual] || '').toUpperCase() === 'SIM', tit: l[idx.titulo] || '', bruto: idx.texto_lido >= 0 ? l[idx.texto_lido] || '' : ''
        };
        var k = chaveRegistro(r);
        if (!existentes.has(k)) { existentes.add(k); registros.push(r); novos++; }
      });
    }
    registros.sort(function (x, y) { return x.ts < y.ts ? -1 : x.ts > y.ts ? 1 : 0; });
    salvar(CHAVE.registros, registros);
    toast(novos + ' leitura(s) nova(s) juntada(s).');
    renderRelatorio(); atualizarContador();
  }
  function chaveRegistro(r) { return r.ts + '|' + r.dev + '|' + r.cod; }

  // ------------------------------------------------------------------ utilidades de tela
  var telaAnterior = 'tela-inicio';
  function mostrarTela(id) {
    var atual = document.querySelector('.tela.ativa');
    if (atual && atual.id !== id && atual.id !== 'tela-leitura') telaAnterior = atual.id;
    if (atual && atual.id === 'tela-leitura') telaAnterior = 'tela-inicio';
    document.querySelectorAll('.tela').forEach(function (t) { t.classList.toggle('ativa', t.id === id); });
    if (id === 'tela-relatorio') renderRelatorio();
    window.scrollTo(0, 0);
  }
  var timerToast = null;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg; t.classList.add('visivel');
    clearTimeout(timerToast);
    timerToast = setTimeout(function () { t.classList.remove('visivel'); }, 3200);
  }
  function horaBR(iso) { try { return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } }
  function dataBR(iso) { try { return new Date(iso).toLocaleDateString('pt-BR'); } catch (e) { return iso; } }
  function carimbo() { var d = new Date(), p = function (n) { return String(n).padStart(2, '0'); }; return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()); }

  // ------------------------------------------------------------------ eventos
  function ligarEventos() {
    $('arq-lista').addEventListener('change', async function (e) {
      var f = e.target.files && e.target.files[0];
      if (f) aplicarLista(await f.text(), f.name);
      e.target.value = '';
    });
    $('operador').addEventListener('change', function () { salvar(CHAVE.operador, this.value.trim()); });
    $('btn-iniciar').addEventListener('click', abrirCamera);
    $('btn-voltar').addEventListener('click', function () { fecharCamera(); mostrarTela('tela-inicio'); });
    document.querySelectorAll('[data-abrir]').forEach(function (b) { b.addEventListener('click', function () { mostrarTela(b.dataset.abrir); }); });
    document.querySelectorAll('[data-voltar]').forEach(function (b) { b.addEventListener('click', function () { mostrarTela(telaAnterior || 'tela-inicio'); }); });

    $('resultado').addEventListener('click', function (e) {
      if (aguardandoConfirma || e.target.closest('button')) return;
      esconderResultado(); pausaAte = 0;
    });
    $('btn-confirma-sim').addEventListener('click', function () {
      var a = aguardandoConfirma; aguardandoConfirma = null;
      if (a) anunciar('doado', a.codigo, a.fonte, true, a.bruto);
    });
    $('btn-confirma-nao').addEventListener('click', function () {
      aguardandoConfirma = null; esconderResultado();
      ultimoAnuncio = { codigo: null, t: 0 }; pausaAte = performance.now() + 600;
    });

    $('btn-lanterna').addEventListener('click', alternarLanterna);
    $('btn-pausa').addEventListener('click', function () {
      pausadoManual = !pausadoManual;
      this.setAttribute('aria-pressed', String(pausadoManual));
      this.querySelector('span').textContent = pausadoManual ? 'Continuar' : 'Pausar';
      $('tela-leitura').classList.toggle('pausado', pausadoManual);
      dica(pausadoManual ? 'Pausado' : '');
    });
    $('btn-digitar').addEventListener('click', function () {
      var d = $('dlg-digitar'); $('campo-numero').value = '';
      if (d.showModal) d.showModal(); else d.setAttribute('open', '');
      setTimeout(function () { $('campo-numero').focus(); }, 50);
    });
    $('btn-digitar-cancelar').addEventListener('click', function () { $('dlg-digitar').close(); });
    $('form-digitar').addEventListener('submit', function (e) {
      var v = $('campo-numero').value;
      e.preventDefault();
      $('dlg-digitar').close();
      if (v.trim()) { prepararAudio(); aguardandoConfirma = null; processarLeitura(v, 'manual'); }
    });

    $('btn-exportar').addEventListener('click', exportarRegistros);
    $('btn-exportar-faltam').addEventListener('click', exportarFaltam);
    $('arq-importar').addEventListener('change', function (e) { if (e.target.files.length) importarRegistros(Array.from(e.target.files)); e.target.value = ''; });
    $('busca-faltam').addEventListener('input', renderFaltam);
    $('btn-limpar').addEventListener('click', function () {
      if (!registros.length) return;
      if (confirm('Apagar as ' + registros.length + ' leituras deste celular? Exporte o CSV antes se ainda precisar delas.')) {
        registros = []; salvar(CHAVE.registros, registros); renderRelatorio(); atualizarContador();
      }
    });

    ['voz', 'som', 'vibrar', 'dupla'].forEach(function (k) {
      var el = $('cfg-' + k); el.checked = !!cfg[k];
      el.addEventListener('change', function () { cfg[k] = el.checked; salvar(CHAVE.config, cfg); });
    });
    $('cfg-modo').value = cfg.modo;
    $('cfg-modo').addEventListener('change', function () { cfg.modo = this.value; salvar(CHAVE.config, cfg); atualizarChipModo(); });
    $('cfg-pausa').value = String(cfg.pausa);
    $('cfg-pausa').addEventListener('change', function () { cfg.pausa = parseInt(this.value, 10) || 1500; salvar(CHAVE.config, cfg); });
    $('btn-testar-avisos').addEventListener('click', function () {
      prepararAudio();
      bipe('doado'); vibrar('doado'); falar('Patrimônio doado');
      setTimeout(function () { bipe('nao_doado'); vibrar('nao_doado'); falar('Patrimônio não doado'); }, 2200);
    });
    $('btn-remover-lista').addEventListener('click', function () {
      if (!lista.size) return;
      if (confirm('Remover a lista de patrimônios deste celular? As leituras continuam guardadas.')) {
        lista = new Map(); listaMeta = null;
        try { localStorage.removeItem(CHAVE.lista); } catch (e) { /* ok */ }
        atualizarInicio(); toast('Lista removida.');
      }
    });

    document.addEventListener('visibilitychange', async function () {
      if (!document.hidden && rodando && 'wakeLock' in navigator) {
        try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { /* ok */ }
      }
    });
  }

  // ------------------------------------------------------------------ offline
  async function registrarOffline() {
    var st = $('offline-status');
    if (!('serviceWorker' in navigator)) { st.textContent = 'Modo offline indisponível neste navegador'; return; }
    try {
      await navigator.serviceWorker.register('sw.js');
      await navigator.serviceWorker.ready;
      var pronto = await caches.match(new URL('vendor/lang/eng.traineddata.gz', location.href).href);
      st.textContent = pronto ? 'Pronto para usar sem internet ✓' : 'Baixando arquivos para uso offline…';
      navigator.serviceWorker.addEventListener('message', function (e) {
        if (e.data === 'cache-completo') st.textContent = 'Pronto para usar sem internet ✓';
      });
    } catch (e) {
      st.textContent = 'Modo offline indisponível (' + e.message + ')';
    }
  }

  // ------------------------------------------------------------------ início
  carregarEstado();
  ligarEventos();
  atualizarInicio();
  $('versao').textContent = 'versão ' + VERSAO;
  prepararBarras();
  prepararOcr().then(atualizarChipModo);
  registrarOffline();

  // ganchos para testes automatizados
  window.__triagem = { processarLeitura: processarLeitura, estado: function () { return { lista: lista.size, registros: registros.slice(), ocrPronto: ocrPronto, zxingPronto: zxingPronto, nativo: !!detectorNativo }; } };
})();
