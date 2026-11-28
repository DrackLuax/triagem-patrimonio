// Testes da lógica de reconhecimento. Rode com:  node tests/matcher.test.js
// Usa números FICTÍCIOS (não são da lista real).
const assert = require('assert');
const M = require('../js/matcher.js');

const lista = new Set(['12345678', '87654321', 'AP123456', 'AP000777']);
const casos = [
  // [texto lido, fonte, status esperado, código esperado]
  ['12345678', 'barcode', 'doado', '12345678'],
  ['0012345678', 'barcode', 'doado', '12345678'],
  ['12.345.678', 'barcode', 'doado', '12345678'],
  ['AP123456', 'barcode', 'doado', 'AP123456'],
  ['ap-123456', 'barcode', 'doado', 'AP123456'],
  ['ORG12345678', 'barcode', 'doado', '12345678'],
  ['123456789', 'barcode', 'confira', '12345678'],      // dígito a mais (verificador?)
  ['11112222', 'barcode', 'nao_doado', '11112222'],
  ['XYZ-9', 'barcode', 'nao_doado', 'XYZ9'],
  ['ORGAO - PATRIMONIO\n12345678', 'ocr', 'doado', '12345678'],
  ['PATRIMÔNIO Nº 1234 5678', 'ocr', 'doado', '12345678'],
  ['12 345 678', 'ocr', 'doado', '12345678'],
  ['I2345G78', 'ocr', 'doado', '12345678'],            // I→1 e G→6
  ['AP 123.456', 'ocr', 'doado', 'AP123456'],
  ['4P123456', 'ocr', 'doado', 'AP123456'],
  ['A P 12345G', 'ocr', 'doado', 'AP123456'],
  ['AP OOO777', 'ocr', 'doado', 'AP000777'],
  ['123456', 'ocr', 'confira', 'AP123456'],             // sem "AP": pede conferência
  ['BIBLIOTECA 12345678', 'ocr', 'doado', '12345678'],
  ['PATRIMONIO 99887766', 'ocr', 'nao_doado', '99887766'],
  ['AP999999', 'ocr', 'nao_doado', 'AP999999'],
  ['BIBLIOTECA CENTRAL', 'ocr', 'nada', null],
  ['', 'ocr', 'nada', null],
  ['LIVRO 2015', 'ocr', 'nada', null],
  ['AP123456 87654321', 'ocr', 'doado', 'AP123456'],
  ['87654321', 'manual', 'doado', '87654321'],
  ['ap 123456', 'manual', 'doado', 'AP123456'],
];
let falhas = 0;
for (const [txt, fonte, st, cod] of casos) {
  const r = M.avaliar(txt, fonte, lista);
  const ok = r.status === st && (cod === null || r.codigo === cod);
  if (!ok) { falhas++; console.log('FALHOU', JSON.stringify(txt), fonte, '->', r.status, r.codigo, 'esperado', st, cod, JSON.stringify(r.candidatos)); }
}
const l1 = M.lerArquivoLista(JSON.stringify({ origem: 'x.pdf', total_itens: 2, itens: [{ p: 'AP123456', t: 'A' }, { p: '12345678', t: 'B' }] }), 'x.json');
assert.strictEqual(l1.mapa.size, 2); assert.strictEqual(l1.mapa.get('12345678'), 'B');
const l2 = M.lerArquivoLista('patrimonio;titulo\n12345678;X\nAP 123456;Y\n', 'x.csv');
assert.deepStrictEqual([...l2.mapa.keys()].sort(), ['12345678', 'AP123456']);
console.log(falhas ? `${falhas} falha(s) de ${casos.length}` : `OK: ${casos.length} casos + leitura de lista`);
process.exit(falhas ? 1 : 0);
