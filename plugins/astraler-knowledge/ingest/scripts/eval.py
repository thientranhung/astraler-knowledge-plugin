"""Chạy eval/questions.yaml qua MCP của Worker astra-knowledge (search_knowledge), báo vị trí của nguồn đúng.

    uv run --with requests --with pyyaml python3 <plugin>/ingest/scripts/eval.py [--url URL] [--k 8] [--instance kb-inside]

Không có --instance: câu hỏi đi qua cách Worker chọn instance theo scope (bo_loc.folder_prefix, ví dụ `inside`).
Có --instance: mọi câu chỉ tìm trong instance đó (tham số ẩn _instance; Worker chỉ nhận tên trong INSTANCES).

Khoá team lấy từ biến ASTRALER_KNOWLEDGE_KEY (tên cũ ASTRA_KNOWLEDGE_KEY vẫn đọc), không có thì từ Keychain
(`astra-knowledge-api-key`); không in ra. Tốn quota tìm kiếm: chỉ chạy khi người giữ kho đồng ý.
"""
import argparse
import os
import re
import subprocess
import sys
from pathlib import Path

import requests
import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import knowledge_root  # noqa: E402

ROOT = knowledge_root()                             # thư mục dữ liệu của người giữ kho (có brief.yaml)


def key() -> str:
    k = os.environ.get("ASTRALER_KNOWLEDGE_KEY") or os.environ.get("ASTRA_KNOWLEDGE_KEY")
    if k:
        return k
    return subprocess.run(["security", "find-generic-password", "-s", "astra-knowledge-api-key", "-w"],
                          capture_output=True, text=True, check=True).stdout.strip()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="https://knowledge.astraler.com/mcp")
    ap.add_argument("--k", type=int, default=8)
    ap.add_argument("--instance", help="chỉ tìm trong instance này (kb-mobile, kb-inside…)")
    a = ap.parse_args()
    h = {"Authorization": f"Bearer {key()}", "Content-Type": "application/json"}
    qs = yaml.safe_load(open(ROOT / "eval" / "questions.yaml", encoding="utf-8"))
    hit1 = dhit1 = 0
    for i, q in enumerate(qs, 1):
        args = {"q": q["hoi"], "k": a.k, **({"_instance": a.instance} if a.instance else {})}
        if q.get("bo_loc", {}).get("folder_prefix"):
            args["scope"] = q["bo_loc"]["folder_prefix"]
        r = requests.post(a.url, headers=h, json={"jsonrpc": "2.0", "id": i, "method": "tools/call",
                                                  "params": {"name": "search_knowledge", "arguments": args}}, timeout=90).json()
        text = r["result"]["content"][0]["text"]
        blocks = re.findall(r"^\d+\. (.*)\n\s+id (\S+) · document (\S+)", text, re.M)
        # Nguồn ghi theo tài liệu (document) và, nếu cần, tên mục; không theo tên phần, vì chia lại thì tên phần đổi.
        def ok(b):
            return b[2] in q["nguon"] and (not q.get("muc") or q["muc"].lower() in b[0].lower())
        pos = next((n for n, b in enumerate(blocks, 1) if ok(b)), None)
        dpos = next((n for n, b in enumerate(blocks, 1) if b[2] in q["nguon"]), None)
        hit1 += pos == 1
        dhit1 += dpos == 1
        bad = [b[1] for b in blocks if any(b[1].startswith(x) for x in q.get("khong_duoc_ra", []))]
        print(f"{q['id']}: tài liệu {dpos or '-'}, mục {pos or '-'} / {len(blocks)}{'  LỌT: ' + ', '.join(bad) if bad else ''}  top1={blocks[0][0][:70] if blocks else '-'}")
    print(f"\nđúng ở vị trí 1: tài liệu {dhit1}/{len(qs)}, mục {hit1}/{len(qs)}")


if __name__ == "__main__":
    main()
