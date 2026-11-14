"""Bộ eval 41 câu của kho kiến thức PM cũ (knowledge/eval/queries.json), chạy trên Worker astra-knowledge.

    uv run --with requests --with pyyaml python3 <plugin>/ingest/scripts/eval41.py [--mode hybrid]

Tên tài liệu trong queries.json là tên file gốc; ánh xạ sang key mới qua manifest của lô upstream-76c074e.
Tính như run-eval.mjs: R@1, R@5, MRR ở mức tài liệu và mức mục, chia theo ngôn ngữ; câu ngoài kho không tính.
"""
import argparse
import csv
import json
import re
import sys
from pathlib import Path

import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import knowledge_root  # noqa: E402
from eval import key  # noqa: E402

ROOT = knowledge_root()                             # thư mục dữ liệu của người giữ kho (có brief.yaml)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="https://knowledge.astraler.com/mcp")
    ap.add_argument("--mode", default="hybrid")
    ap.add_argument("--instance", help="instance AI Search để so (Worker chỉ nhận instance trong INSTANCES)")
    a = ap.parse_args()
    name2doc = {}
    for r in csv.DictReader(open(ROOT / "batches/upstream-76c074e/manifest.csv", encoding="utf-8")):
        name2doc[Path(r["file_goc"]).stem] = r["key"]
    # queries.json gọi hai chuẩn bằng tên tài liệu, còn file gốc là standards/<type>/*.md: thiếu hai dòng này thì
    # st-01..03 bị coi là ngoài kho và st-04 trượt oan (sửa 2026-11-14).
    name2doc |= {"Experiments Template": "co/pm/std/experiment-template.md",
                 "Bet Quality Bar": "co/pm/std/bet-quality-bar.md"}
    cases = json.load(open(ROOT.parent / "eval/queries.json", encoding="utf-8"))["cases"]
    h = {"Authorization": f"Bearer {key()}", "Content-Type": "application/json"}
    rows = []
    for i, c in enumerate(cases, 1):
        want = [name2doc.get(d) for d in ([c["doc"]] if isinstance(c["doc"], str) else c["doc"] or [])]
        r = requests.post(a.url, headers=h, json={"jsonrpc": "2.0", "id": i, "method": "tools/call", "params": {
            "name": "search_knowledge", "arguments": {"q": c["q"], "k": 5, "mode": a.mode, **({"_instance": a.instance} if a.instance else {})}}}, timeout=90).json()
        text = r["result"]["content"][0]["text"]
        blocks = re.findall(r"^\d+\. (.*)\n\s+id (\S+) · document (\S+)", text, re.M)
        doc_rank = next((n for n, b in enumerate(blocks, 1) if b[2] in want), 0)
        sec = (c.get("section") or "").lower()
        sec_rank = next((n for n, b in enumerate(blocks, 1) if b[2] in want and (not sec or sec in b[0].lower())), 0)
        rows.append({"id": c["id"], "lang": c["lang"], "in": c.get("in_corpus", True) is not False and any(want),
                     "doc": doc_rank, "sec": sec_rank, "q": c["q"], "top": blocks[0][0] if blocks else "—"})

    def agg(sel, k):
        s = [r for r in rows if r["in"] and sel(r)]
        n = len(s) or 1
        return len(s), sum(r[k] == 1 for r in s) / n, sum(r[k] > 0 for r in s) / n, sum(1 / r[k] for r in s if r[k]) / n

    print(f"astra-knowledge eval41 · {a.instance or 'mặc định'} · mode {a.mode} · {len(cases)} câu ({sum(not r['in'] for r in rows)} ngoài kho, không tính)\n")
    print("level    lang   n   R@1   R@5   MRR")
    for lvl in ("doc", "sec"):
        for lang in ("all", "en", "vi"):
            n, r1, r5, mrr = agg(lambda r: lang == "all" or r["lang"] == lang, lvl)
            print(f"{lvl:8} {lang:4} {n:3}  {r1:4.0%}  {r5:4.0%}  {mrr:.2f}")
    print("\ncâu trượt (doc rank / section rank):")
    for r in rows:
        if r["in"] and r["sec"] != 1:
            print(f"  {r['id']} {r['doc'] or '-'}/{r['sec'] or '-'}  {r['q'][:50]:50} → {r['top'][:60]}")


if __name__ == "__main__":
    main()
