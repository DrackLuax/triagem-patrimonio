# Triagem de Patrimônio

Aplicativo web para celular (PWA) que ajuda a separar livros para doação.
A pessoa aponta a câmera para a **plaqueta de patrimônio**, e o celular responde na hora com **som, voz e cor**:

| Resultado | Tela | Voz | Destino |
|---|---|---|---|
| Número está na lista | verde ✓ | "Patrimônio doado" | caminhão |
| Número fora da lista | vermelha ✗ | "Patrimônio não doado" | fica / outro canto |
| Leitura incompleta | âmbar ! | "Conferir número" | a pessoa confere e confirma |

- Lê **código de barras** (Code 128, Code 39, EAN, ITF, QR etc.) e **número impresso** (OCR), automaticamente.
- Aceita os dois formatos de patrimônio: **8 dígitos** (`12345678`) e **AP + 6 dígitos** (`AP123456`), com pontos, hífens, espaços, zeros à esquerda e as trocas comuns do OCR (O→0, I→1, S→5, B→8…).
- Funciona **sem internet** depois da primeira abertura. **Nenhuma imagem ou número sai do celular.**
- Cada celular guarda um registro de leituras (data, hora, operador, número, resultado, texto lido). No fim, os CSVs dos celulares podem ser juntados em um só para ver **o que ainda falta**.

## Dados confidenciais: o que NÃO vai para o GitHub

O repositório tem **só o código**. A lista real de patrimônios **não** fica nele:

- `dados/`, `*.pdf`, `lista_doacao*.json/csv` e os CSVs exportados estão no `.gitignore`.
- Os testes e o exemplo usam números **fictícios**.
- Cada celular recebe a lista separadamente (por exemplo, pelo WhatsApp institucional) e a carrega no app. Ela fica salva **só naquele aparelho**.

> Antes de cada `git push`, rode `git status` e confira se nenhum arquivo de dados aparece na lista.

## Como gerar a lista a partir do Termo de Baixa (PDF)

```bash
pip install pdfplumber
python scripts/extrair_lista.py caminho/do/termo.pdf --saida dados/ --esperado 1925
```

O script mostra a conferência (quantidade de itens, numeração sem buracos, patrimônios repetidos, soma dos valores × total do PDF) e gera:

- `dados/lista_doacao.json`, que é o arquivo carregado no app;
- `dados/lista_doacao.csv`, uma planilha para conferência humana.

## Como usar no celular

1. Abra o endereço do app no **Chrome (Android)** ou no **Safari (iPhone)**, de preferência no Wi-Fi na primeira vez (baixa cerca de 16 MB para funcionar offline).
2. Menu do navegador → **Adicionar à tela inicial**.
3. **Carregar arquivo da lista** → escolha o `lista_doacao.json`.
4. Digite seu nome e toque em **Abrir câmera**.
5. Coloque o número (ou o código de barras) dentro da moldura. Espere o aviso e passe para o próximo livro.

Dicas:
- Plaqueta brilhante? Incline um pouco o livro para tirar o reflexo, ou use a **Lanterna**.
- Plaqueta ilegível? Toque em **Digitar**.
- Para ler texto, o app exige **duas leituras iguais seguidas** antes de responder (dá para desligar em Configurações), o que evita que um dígito lido errado mande um livro para o caminhão.
- No fim: **Relatório → Exportar registros** em cada celular; em um deles, **Juntar registros de outro celular** e veja a lista **"ainda não lidos"**.

## Publicar com GitHub Pages (HTTPS é obrigatório para a câmera)

Settings → Pages → *Deploy from a branch* → `main` / `(root)`.
O endereço fica `https://SEU-USUARIO.github.io/triagem-patrimonio/`.

## Desenvolvimento

```bash
python3 -m http.server 8080      # abra http://localhost:8080
node tests/matcher.test.js       # testes da lógica de reconhecimento
```

Ao mudar arquivos do app, aumente a versão em `sw.js` (`CACHE`) e em `js/app.js` (`VERSAO`) para os celulares baixarem a atualização.

### Estrutura

```
index.html               telas do app
css/app.css              visual
js/matcher.js            reconhecimento e normalização dos números (testável sem navegador)
js/app.js                câmera, leitura, avisos, registros, relatório
sw.js                    funcionamento offline
scripts/extrair_lista.py gera a lista a partir do PDF
vendor/                  tesseract.js 7 (OCR) e zxing-wasm 3 (código de barras), locais
tests/                   testes com números fictícios
dados/                   só exemplo fictício; dados reais ficam fora do Git
```

## Limitações conhecidas

- O OCR lê texto **na horizontal**. Se a plaqueta estiver de lado, gire o celular.
- Se o código de barras tiver **dígito verificador** extra (9 dígitos), o app mostra "Conferir número" em vez de decidir sozinho.
- O app ajuda na separação física, mas **não substitui** a conferência formal do processo de baixa.
