#!/usr/bin/env python3
"""
Extrai a lista de patrimônios de um "Termo de Baixa" em PDF e gera o arquivo
que o aplicativo carrega (lista_doacao.json) + uma planilha de conferência (CSV).

Uso:
    pip install pdfplumber
    python scripts/extrair_lista.py caminho/do/termo.pdf --saida dados/ --esperado 1925

Os arquivos gerados ficam em dados/ e NÃO vão para o GitHub (.gitignore).
"""
import argparse
import csv
import json
import re
import sys
from datetime import datetime
from pathlib import Path

try:
    import pdfplumber
except ImportError:
    sys.exit("Instale a dependência primeiro:  pip install pdfplumber")

NUM = r"(?:AP\d{6}|\d{8})"
VAL = r"\d{1,3}(?:\.\d{3})*,\d{2}"
LINHA_ITEM = re.compile(
    rf"^(\d{{1,5}})\s+({NUM})\s+({NUM}|\S+)\s+(.*?)\s+(\S+)\s+({VAL})\s+({VAL})\s+({VAL})$"
)
LINHA_TOTAL = re.compile(rf"^Total:\s+({VAL})")


def brl(txt: str) -> float:
    return float(txt.replace(".", "").replace(",", "."))


def titulo_curto(desc: str) -> str:
    d = re.sub(r"\s+", " ", desc).strip()
    m = re.search(r"(?:T[ÍI]TULO|DESCRICAO COMPLEMENTAR)\s*:\s*(.*)", d)
    if m:
        d = m.group(1)
    else:
        d = re.sub(r"^LIVRO\s*-\s*-\s*", "", d)
    d = re.split(r"\s+/\s+|\s+-\s+(?:AUTOR|SUBT[ÍI]TULO|EDITORA)\b", d)[0]
    return d.strip(" -/")[:90]


def extrair(pdf_path: Path):
    itens, total_pdf = [], None
    with pdfplumber.open(pdf_path) as pdf:
        for page in pdf.pages:
            atual = None
            for linha in (page.extract_text() or "").splitlines():
                linha = linha.strip()
                m = LINHA_ITEM.match(linha)
                if m:
                    atual = {
                        "item": int(m.group(1)),
                        "patrimonio": m.group(2),
                        "cod_antigo": m.group(3),
                        "descricao": m.group(4),
                        "situacao": m.group(5),
                        "vl_aquisicao": brl(m.group(6)),
                    }
                    itens.append(atual)
                    continue
                t = LINHA_TOTAL.match(linha)
                if t:
                    total_pdf = brl(t.group(1))
                    atual = None
                    continue
                if atual and not linha.startswith(("##", "**", "010-Relatorio")):
                    atual["descricao"] += " " + linha
    return itens, total_pdf


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pdf", type=Path)
    ap.add_argument("--saida", type=Path, default=Path("dados"))
    ap.add_argument("--esperado", type=int, help="quantidade de itens que o termo deveria ter")
    args = ap.parse_args()

    itens, total_pdf = extrair(args.pdf)
    numeros = [i["item"] for i in itens]
    patrimonios = [i["patrimonio"] for i in itens]

    print(f"Itens extraídos: {len(itens)}")
    faltando = sorted(set(range(1, max(numeros) + 1)) - set(numeros)) if numeros else []
    repetidos = sorted({p for p in patrimonios if patrimonios.count(p) > 1})
    print(f"  numeração de 1 a {max(numeros) if numeros else 0}; números de item faltando: {faltando or 'nenhum'}")
    print(f"  patrimônios repetidos: {repetidos or 'nenhum'}")
    print(f"  formato 8 dígitos: {sum(1 for p in patrimonios if p.isdigit())}"
          f" | formato AP+6: {sum(1 for p in patrimonios if p.startswith('AP'))}")
    diferentes = [i for i in itens if i["cod_antigo"] != i["patrimonio"]]
    print(f"  itens com Cód. Antigo diferente do Patrimônio: {len(diferentes)}")
    soma = round(sum(i["vl_aquisicao"] for i in itens), 2)
    if total_pdf is not None:
        ok = "OK" if abs(soma - total_pdf) < 0.005 else "DIVERGENTE"
        print(f"  soma Vl. Aquisição: {soma:.2f} | Total do PDF: {total_pdf:.2f} -> {ok}")
    if args.esperado is not None:
        dif = len(itens) - args.esperado
        print(f"  esperado: {args.esperado} -> " + ("bate" if dif == 0 else f"{'sobram' if dif > 0 else 'faltam'} {abs(dif)}"))

    args.saida.mkdir(parents=True, exist_ok=True)
    codigos = []
    for i in itens:
        codigos.append({"p": i["patrimonio"], "t": titulo_curto(i["descricao"])})
        if i["cod_antigo"] != i["patrimonio"] and re.fullmatch(NUM, i["cod_antigo"]):
            codigos.append({"p": i["cod_antigo"], "t": titulo_curto(i["descricao"]), "alias_de": i["patrimonio"]})

    lista = {
        "formato": "triagem-patrimonio/1",
        "origem": args.pdf.name,
        "gerado_em": datetime.now().isoformat(timespec="seconds"),
        "total_itens": len(itens),
        "itens": codigos,
    }
    (args.saida / "lista_doacao.json").write_text(json.dumps(lista, ensure_ascii=False), encoding="utf-8")
    with open(args.saida / "lista_doacao.csv", "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f, delimiter=";")
        w.writerow(["item", "patrimonio", "cod_antigo", "titulo", "situacao"])
        for i in itens:
            w.writerow([i["item"], i["patrimonio"], i["cod_antigo"], titulo_curto(i["descricao"]), i["situacao"]])
    print(f"Arquivos gerados em {args.saida}/: lista_doacao.json, lista_doacao.csv")


if __name__ == "__main__":
    main()
