/*
 * matcher.js — reconhece números de patrimônio em texto lido pela câmera
 * (código de barras ou OCR) e compara com a lista de doação.
 *
 * Formatos aceitos na lista: 8 dígitos (12345678) e "AP" + 6 dígitos (AP123456).
 * Variações tratadas na leitura:
 *   - espaços, pontos, hífens, barras:  "AP 500.078", "12.501.134", "1250-1134"
 *   - zeros à esquerda no código de barras: "0012345678"
 *   - letras confundidas pelo OCR: O→0, I/L→1, S→5, B→8, Z→2, G→6 ...
 *   - "AP" lido como "4P", "A P", "AP-", "AP:"
 * Leituras "parciais" (ex.: 8 dígitos dentro de um número maior, ou 6 dígitos
 * sem o "AP") nunca dão "doado" direto: viram CONFIRA para a pessoa olhar.
 */
(function (root) {
  'use strict';

  var CONFUSAO = { O: '0', Q: '0', D: '0', U: '0', I: '1', L: '1', T: '1', J: '1', '|': '1', '!': '1',
                   Z: '2', E: '3', A: '4', S: '5', G: '6', B: '8' };
  var CONF_CLASSE = '0-9OQDUILTJ|!ZEASGB';

  function semAcento(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
  }

  function corrigirDigitos(s) {
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      out += (c >= '0' && c <= '9') ? c : (CONFUSAO[c] || '');
    }
    return out;
  }

  function contaDigitos(s) {
    var n = 0;
    for (var i = 0; i < s.length; i++) if (s[i] >= '0' && s[i] <= '9') n++;
    return n;
  }

  /** Normaliza um código já conhecido (da lista ou digitado). */
  function normalizarCodigo(s) {
    var t = semAcento(s).replace(/[^A-Z0-9]/g, '');
    var m = /^(?:AP|4P)([0-9]{6})$/.exec(t);
    if (m) return 'AP' + m[1];
    if (/^[0-9]+$/.test(t)) {
      var z = t.replace(/^0+(?=[0-9]{8}$)/, '');
      if (z.length === 8) return z;
      if (t.length === 6) return t; // decidido em candidatos()
    }
    return t;
  }

  function add(lista, vistos, codigo, exato, origem) {
    var k = codigo + (exato ? '!' : '?');
    if (vistos[k]) return;
    vistos[k] = 1;
    lista.push({ codigo: codigo, exato: exato, regra: origem });
  }

  /**
   * Extrai candidatos de um texto bruto.
   * @param {string} texto
   * @param {'barcode'|'ocr'|'manual'} fonte
   * @returns {{codigo:string, exato:boolean, regra:string}[]}
   */
  function candidatos(texto, fonte) {
    var out = [], vistos = {};
    var up = semAcento(texto);
    var ocr = fonte === 'ocr';

    // 1) AP + 6 dígitos (tolerando separadores e confusões do OCR)
    var reAP = new RegExp('(^|[^A-Z0-9])(A|4)\\s*P\\s*[-.:/]?\\s*([' + CONF_CLASSE + '](?:[.\\s]?[' + CONF_CLASSE + ']){5})([' + CONF_CLASSE + ']*)', 'g');
    var m, resto = up;
    while ((m = reAP.exec(up)) !== null) {
      var bruto = m[3].replace(/[\s.]/g, '');
      if (contaDigitos(bruto) < 3) continue;
      var dig6 = ocr ? corrigirDigitos(bruto) : bruto.replace(/[^0-9]/g, '');
      if (dig6.length !== 6) continue;
      add(out, vistos, 'AP' + dig6, !m[4], m[4] ? 'ap6-prefixo' : 'ap6');
      var ini = m.index + m[1].length, fim = m.index + m[0].length;
      resto = resto.slice(0, ini) + ' '.repeat(fim - ini) + resto.slice(fim);
    }

    // 2) Sequências numéricas (fora do que já foi lido como AP)
    if (!ocr) {
      var reNum = /[0-9](?:[0-9]|[.\-](?=[0-9]))*/g;
      while ((m = reNum.exec(resto)) !== null) avaliarDigitos(m[0].replace(/[.\-]/g, ""));
    } else {
      // OCR: trabalha palavra por palavra; só "conserta" letras em palavras que já
      // são quase todas dígitos, e só junta palavras vizinhas que são só dígitos
      // (ex.: "1250 1134" ou "12.501.134").
      var palavras = resto.split(/\s+/), grupo = '';
      for (var w = 0; w < palavras.length; w++) {
        var tok = palavras[w].replace(/^[^A-Z0-9|!]+|[^A-Z0-9|!]+$/g, '').replace(/[.\-,]/g, '');
        var dig = '';
        if (tok.length >= 2 && contaDigitos(tok) >= Math.max(2, tok.length - 2) && /^[A-Z0-9|!]+$/.test(tok)) {
          dig = corrigirDigitos(tok);
        } else if (tok) {
          var runs = tok.split(/[^0-9]+/);
          for (var r = 0; r < runs.length; r++) if (runs[r].length >= 6) avaliarDigitos(runs[r]);
        }
        if (dig && dig.length < 8 && (grupo + dig).length <= 12) {
          grupo += dig;
          continue;
        }
        if (grupo) { avaliarDigitos(grupo); grupo = ''; }
        if (dig) avaliarDigitos(dig);
      }
      if (grupo) avaliarDigitos(grupo);
    }

    function avaliarDigitos(d) {
      if (!d) return;
      if (d.length === 8) { add(out, vistos, d, true, 'n8'); return; }
      if (d.length > 8) {
        var semZero = d.replace(/^0+/, '');
        if (semZero.length === 8) { add(out, vistos, semZero, true, 'n8-zeros'); return; }
        for (var i = 0; i + 8 <= d.length; i++) add(out, vistos, d.substr(i, 8), false, 'n8-janela');
        return;
      }
      if (d.length === 6) { add(out, vistos, 'AP' + d, false, 'ap6-sem-prefixo'); return; }
      if (d.length === 7 && d[0] === '0') { add(out, vistos, 'AP' + d.slice(1), false, 'ap6-sem-prefixo'); }
    }

    return out;
  }

  /**
   * Avalia uma leitura contra a lista.
   * @param {string} texto  texto lido
   * @param {'barcode'|'ocr'|'manual'} fonte
   * @param {{has:function(string):boolean}} lista  Set/Map com os códigos normalizados
   * @returns {{status:'doado'|'nao_doado'|'confira'|'nada', codigo:string|null, candidatos:Array}}
   */
  function avaliar(texto, fonte, lista) {
    var c = candidatos(texto, fonte);
    var i;
    for (i = 0; i < c.length; i++) if (c[i].exato && lista.has(c[i].codigo)) return { status: 'doado', codigo: c[i].codigo, candidatos: c };
    for (i = 0; i < c.length; i++) if (!c[i].exato && lista.has(c[i].codigo)) return { status: 'confira', codigo: c[i].codigo, candidatos: c };
    for (i = 0; i < c.length; i++) if (c[i].exato) return { status: 'nao_doado', codigo: c[i].codigo, candidatos: c };
    if (fonte !== 'ocr') {
      // código de barras / digitação: qualquer conteúdo legível é uma leitura válida
      var bruto = semAcento(texto).replace(/[^A-Z0-9]/g, '');
      if (bruto.length >= 4) return { status: 'nao_doado', codigo: bruto, candidatos: c };
    }
    return { status: 'nada', codigo: null, candidatos: c };
  }

  /** Lê o arquivo da lista (JSON do script, CSV ou texto qualquer). */
  function lerArquivoLista(texto, nomeArquivo) {
    var mapa = new Map();
    var meta = { origem: nomeArquivo || '', total_itens: null };
    var json = null;
    try { json = JSON.parse(texto); } catch (e) { json = null; }
    if (json && Array.isArray(json.itens)) {
      meta.origem = json.origem || meta.origem;
      meta.total_itens = json.total_itens || null;
      meta.gerado_em = json.gerado_em || null;
      json.itens.forEach(function (it) {
        var cod = normalizarCodigo(it.p || it.patrimonio || '');
        if (/^(AP[0-9]{6}|[0-9]{8})$/.test(cod)) mapa.set(cod, it.t || it.titulo || '');
      });
    } else {
      var re = /\b(AP\s?[0-9]{6}|[0-9]{8})\b/gi, m;
      var up = semAcento(texto);
      while ((m = re.exec(up)) !== null) mapa.set(normalizarCodigo(m[1]), '');
    }
    if (!meta.total_itens) meta.total_itens = mapa.size;
    return { mapa: mapa, meta: meta };
  }

  var api = { candidatos: candidatos, avaliar: avaliar, normalizarCodigo: normalizarCodigo,
              lerArquivoLista: lerArquivoLista, corrigirDigitos: corrigirDigitos };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Matcher = api;
})(typeof self !== 'undefined' ? self : this);
