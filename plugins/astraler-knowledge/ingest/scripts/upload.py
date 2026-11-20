"""Đẩy các file của một lô lên Cloudflare AI Search (Items API), theo batches/<lô>/parts.csv.

    CF_TOKEN=$(npx wrangler auth token | tail -1) \
      uv run --with requests python3 <plugin>/ingest/scripts/upload.py <lô> [--only N] [--key KEY ...]

Token chỉ đọc từ biến môi trường CF_TOKEN, không bao giờ in ra. Chỉ chạy sau khi người giữ kho đồng ý.
Ghi kết quả vào batches/<lô>/upload-log.csv (nối thêm, mỗi lần chạy một mốc thời gian).
"""
import argparse
import csv
import datetime
import json
import os
import sys
import time
from pathlib import Path

import requests
import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import ListingError, knowledge_root, list_all_pages  # noqa: E402

ROOT = knowledge_root()                             # thư mục dữ liệu của người giữ kho (có brief.yaml)
BRIEF = yaml.safe_load(open(ROOT / "brief.yaml", encoding="utf-8"))
BASE = (f"https://api.cloudflare.com/client/v4/accounts/{BRIEF['account_id']}/ai-search/namespaces/"
        f"{BRIEF['namespace']}/instances/{BRIEF['instance']}")


def list_items(token: str) -> list[dict]:
    """Mọi item của instance; ListingError nếu không đọc đủ (trang lỗi hay 429 không còn bị coi là trang cuối)."""
    return list_all_pages(lambda page: requests.get(
        f"{BASE}/items", headers={"Authorization": f"Bearer {token}"},
        params={"page": page, "per_page": 50}, timeout=60).json())


def meta(row: dict) -> dict:
    m = {"version": row["version"], "is_latest": row["is_latest"], "status": row["status"],
         "platform": row["platform"]}
    if row.get("doc_date"):
        m["doc_date"] = row["doc_date"] if "T" in row["doc_date"] else row["doc_date"] + "T00:00:00Z"
    return {k: v for k, v in m.items() if v not in ("", None)}


def upload(token: str, key: str, path: Path, m: dict, wait: bool = True) -> dict:
    for attempt in range(3):
        try:
            with open(path, "rb") as f:
                r = requests.post(f"{BASE}/items", headers={"Authorization": f"Bearer {token}"},
                                  files={"file": (key, f)},
                                  data={"metadata": json.dumps(m), "wait_for_completion": "true" if wait else "false"}, timeout=120)
        except requests.RequestException as e:   # timeout, mạng: chờ rồi thử lại
            d = {"success": False, "errors": [{"message": f"{type(e).__name__}"}]}
            time.sleep(10 * (attempt + 1))
            continue
        try:
            d = r.json()
        except ValueError:
            d = {"success": False, "errors": [{"message": f"HTTP {r.status_code}"}]}
        overloaded = any("overloaded" in str(e.get("message", "")) for e in d.get("errors") or [])
        if d.get("success") or (r.status_code < 500 and r.status_code != 429 and not overloaded):
            return d
        time.sleep(10 * (attempt + 1))   # quá tải hoặc 5xx: chờ rồi thử lại
    return d


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("batch")
    ap.add_argument("--only", type=int, help="chỉ đẩy N file đầu (để thử)")
    ap.add_argument("--key", action="append", default=[], help="chỉ đẩy các key này")
    ap.add_argument("--no-wait", action="store_true", help="không chờ index xong từng file (lô lớn)")
    ap.add_argument("--instance", default=BRIEF["instance"], help="instance đích (mặc định theo brief.yaml)")
    ap.add_argument("--tree", help="thư mục cây key (mặc định = tên instance)")
    ap.add_argument("--prune", help="xoá item dưới tiền tố này (ví dụ co/pm/) không còn trong parts; cần người giữ kho đồng ý")
    a = ap.parse_args()
    global BASE
    BASE = BASE.rsplit("/", 1)[0] + "/" + a.instance
    tree = a.tree or a.instance
    token = os.environ.get("CF_TOKEN")
    if not token:
        sys.exit("thiếu CF_TOKEN")
    bdir = ROOT / "batches" / a.batch
    rows = list(csv.DictReader(open(bdir / ("parts.csv" if tree == "kb-mobile" else f"parts-{tree}.csv"), encoding="utf-8")))
    if a.key:
        rows = [r for r in rows if r["key"] in set(a.key)]
    if a.only:
        rows = rows[: a.only]
    stamp = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    log = bdir / "upload-log.csv"
    new = not log.exists()
    ok = fail = 0
    with open(log, "a", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        if new:
            w.writerow(["at", "key", "success", "id", "status", "chunks_count", "error"])
        for r in rows:
            path = ROOT / tree / r["key"]
            missing = [k for k in ("version",) if not r.get(k)]
            if missing or not path.is_file() or len(r["key"]) > 128:
                w.writerow([stamp, r["key"], False, "", "", "", f"bỏ qua: {missing or 'không có file hoặc key dài'}"])
                fail += 1
                continue
            d = upload(token, r["key"], path, meta(r), wait=not a.no_wait)
            res = d.get("result") or {}
            err = "; ".join(e.get("message", "") for e in d.get("errors") or [])
            w.writerow([stamp, r["key"], bool(d.get("success")), res.get("id", ""), res.get("status", ""),
                        res.get("chunks_count", ""), err])
            f.flush()
            if d.get("success"):
                ok += 1
            else:
                fail += 1
                print(f"lỗi: {r['key']}: {err}")
    print(f"{ok} thành công, {fail} lỗi; log: {log}")
    if a.prune and not a.key and not a.only:
        keep = {r["key"] for r in rows}
        try:
            items = list_items(token)
        except ListingError as e:   # danh sách thiếu thì không xoá gì: "0 cũ" trên danh sách thiếu là sai
            sys.exit(f"không prune: {e}")
        stale = [it for it in items if it["key"].startswith(a.prune) and it["key"] not in keep]
        gone = 0
        for it in stale:
            try:
                d = requests.delete(f"{BASE}/items/{it['id']}", headers={"Authorization": f"Bearer {token}"},
                                    timeout=60).json()
            except (requests.RequestException, ValueError):
                d = {}
            if d.get("success"):
                gone += 1
            else:
                print(f"lỗi xoá: {it['key']}")
        print(f"{len(items)} item trong instance; {len(stale)} cũ dưới {a.prune}; đã xoá {gone}")


if __name__ == "__main__":
    main()
