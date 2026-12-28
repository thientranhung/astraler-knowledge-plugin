"""Chia tài liệu của một lô thành các file thân thiện với AI Search, theo ai-search/rules.md.

    uv run --with tiktoken --with pyyaml python3 <plugin>/ingest/scripts/prepare.py <lô>

Đọc  ai-search/batches/<lô>/manifest.csv
Ghi  ai-search/kb-mobile/<key>            (tài liệu ngắn: một file)
     ai-search/kb-mobile/<key bỏ .md>/NN-<mục>.md   (tài liệu dài: nhiều phần)
     ai-search/batches/<lô>/parts.csv     (mỗi file sẽ upload một dòng, kèm metadata)

Không sửa chữ của tài liệu gốc: chỉ bỏ dòng H1, dọn phần đánh dấu của docs site (common.clean_source: ghim `{#id}`,
khối Mermaid trong <details>, :::note Source, đích của link nội bộ, ảnh thành "(Image: alt)", in nghiêng; `--raw` để
giữ nguyên), cắt theo mục và thêm khối đầu file. Bản gốc trong sources/ không đổi.
Dòng có `loai_bo`, `hoi_lai`, thiếu version, thiếu tom_tat hay tom_tat tiếng Việt thì bỏ qua và in ra để hỏi lại.
Sau khi cắt, ghép các phần lại so với bản đã dọn: dòng nào mất thì in ra và thoát mã 1.
"""
import csv
import re
import shutil
import sys
import unicodedata
from pathlib import Path

import tiktoken

ENC = tiktoken.get_encoding("cl100k_base")  # AI Search đếm token bằng cl100k_base
BUDGET = 900        # token mỗi file, kể cả khối đầu: dưới chunk 1024 → mỗi file ≈ một chunk
sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import brief_instance, clean_source, confluence_ref, knowledge_root, looks_vietnamese, lost_lines, strip_heading_pins  # noqa: E402

ROOT = knowledge_root()                             # thư mục dữ liệu của người giữ kho (có brief.yaml)
CONTENT = ROOT.parent                               # thư mục cha (file_goc tính từ đây, ví dụ ai-search/sources/…)
OUT = ROOT / "kb-mobile"


def ntok(s: str) -> int:
    return len(ENC.encode(s))


def slug(s: str, n: int = 40) -> str:
    s = unicodedata.normalize("NFKD", s.replace("đ", "d").replace("Đ", "D"))
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return s[:n].rstrip("-") or "muc"


def blocks(text: str) -> list[str]:
    """Đoạn văn, bảng và khối code: không bao giờ cắt bên trong."""
    out, cur, fence = [], [], False
    for line in text.split("\n"):
        if line.strip().startswith("```"):
            fence = not fence
        if not fence and line.strip() == "" and cur:
            out.append("\n".join(cur)); cur = []
        elif line.strip() or fence:
            cur.append(line)
    if cur:
        out.append("\n".join(cur))
    return out


def _is_heading(block: str) -> bool:
    return bool(re.fullmatch(r"#{1,6} [^\n]+", block.strip()))


def split_table(block: str, budget: int) -> list[str]:
    lines = block.split("\n")
    head, rows = lines[:2], lines[2:]
    parts, cur = [], []
    for r in rows:
        if cur and ntok("\n".join(head + cur + [r])) > budget:
            parts.append("\n".join(head + cur)); cur = []
        cur.append(r)
    parts.append("\n".join(head + cur))
    return parts


def sections(text: str, level: int) -> list[tuple[str, str]]:
    """[(tiêu đề, nội dung)] theo heading cấp `level`, bỏ qua heading trong khối code."""
    pat = re.compile(rf"^{'#' * level} (.+)$")
    out, title, cur, fence = [], "", [], False
    for line in text.split("\n"):
        if line.strip().startswith("```"):
            fence = not fence
        m = None if fence else pat.match(line)
        if m:
            if "".join(cur).strip() or title:
                out.append((title, "\n".join(cur).strip()))
            title, cur = m.group(1).strip(), [line]
        else:
            cur.append(line)
    if "".join(cur).strip():
        out.append((title, "\n".join(cur).strip()))
    return out


def pieces(text: str, budget: int, level: int = 2) -> list[tuple[str, str]]:
    """Cắt thành các mảnh ≤ budget: theo ##, rồi ###, rồi theo đoạn; bảng dài tách theo dòng."""
    out = []
    for title, body in sections(text, level):
        if ntok(body) <= budget:
            out.append((title, body)); continue
        if level < 3 and len(sections(body, level + 1)) > 1:
            sub = pieces(body, budget, level + 1)
            out += [(title if not t or t == title else f"{title} › {t}", b) for t, b in sub]
            continue
        cur = []
        for b in blocks(body):
            if b.lstrip().startswith("|") and ntok(b) > budget:
                bs = split_table(b, budget)
            elif ntok(b) > budget and not any(l.lstrip().startswith(("```", "~~~", "|")) for l in b.split("\n")):
                # A long list or paragraph run with no blank lines (and no fence or table inside): cut between
                # lines into chunks under the budget, each chunk keeping its single line breaks.
                bs, cur_lines = [], []
                for line in b.split("\n"):
                    if cur_lines and ntok("\n".join(cur_lines + [line])) > budget:
                        bs.append("\n".join(cur_lines)); cur_lines = []
                    cur_lines.append(line)
                bs.append("\n".join(cur_lines))
            else:
                bs = [b]
            for x in bs:
                if cur and ntok("\n\n".join(cur + [x])) > budget:
                    # A heading stays with what follows it: left at the end of a part, its table opens the next part
                    # under another section's name (Team PM batch, 2026-12-28).
                    carry = []
                    while cur and _is_heading(cur[-1]):
                        carry.insert(0, cur.pop())
                    if cur:
                        out.append((title, "\n\n".join(cur)))
                    cur = carry
                cur.append(x)
        if cur:
            out.append((title, "\n\n".join(cur)))
    return out


def group(ps: list[tuple[str, str]], budget: int) -> list[tuple[list[str], str]]:
    """Gộp các mảnh liền nhau cho tới gần budget, để không sinh file quá vụn."""
    out, titles, cur = [], [], []
    for t, b in ps:
        if cur and ntok("\n\n".join(cur + [b])) > budget:
            out.append((titles, "\n\n".join(cur))); titles, cur = [], []
        titles.append(t); cur.append(b)
    if cur:
        out.append((titles, "\n\n".join(cur)))
    return out


def header(r: dict, part: str, i: int, n: int) -> str:
    """Khối đầu file. Tóm tắt của cả tài liệu chỉ nằm ở phần 1: lặp nó ở mọi phần làm các phần
    của một tài liệu trông giống nhau khi embed, tìm đúng mục kém đi (eval41, 2026-11-13)."""
    k = r["key"]
    who = f"Project {k.split('/')[1].capitalize()}" if k.startswith("prj/") else "Company"   # English, like the KB (2026-11-19)
    sec = f" — {part}" if part else ""
    pos = f" · part {i}/{n}" if n > 1 else ""
    lines = [f"# {r['tieu_de']}{sec}", "",
             f"> **{r['loai']} · {who} · v{r['version']} · {r['status']} · {r['doc_date']}{pos}**"]
    if i == 1:
        lines.append(f"> Summary: {r['tom_tat']}")
    lines.append(f"> Source: {r['nguon']} · Owner: {r['owner']}" + confluence_ref(r))
    return "\n".join(lines) + "\n\n"


def xlsx_to_md(path: Path) -> str:
    """Mỗi sheet một mục `## <sheet>`, mỗi dòng có dữ liệu một hàng bảng; bỏ cột và dòng trống."""
    import openpyxl
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    cell = lambda v: "" if v is None else str(v).replace("|", "\\|").replace("\n", " ").strip()
    out = []
    for ws in wb.worksheets:
        rows = [[cell(v) for v in row] for row in ws.iter_rows(values_only=True)]
        rows = [r for r in rows if any(r)]
        if not rows:
            continue
        width = max(max((i + 1 for i, v in enumerate(r) if v), default=0) for r in rows)
        rows = [(r + [""] * width)[:width] for r in rows]
        head, body = rows[0], rows[1:]
        out.append(f"## {ws.title}\n\n| " + " | ".join(h or "-" for h in head) + " |\n|" + "---|" * width +
                   "".join("\n| " + " | ".join(r) + " |" for r in body))
    return "\n\n".join(out) + "\n"


def main(batch: str, tree: str = "kb-mobile", raw: bool = False) -> None:
    global OUT
    OUT = ROOT / tree
    bdir = ROOT / "batches" / batch
    rows = list(csv.DictReader(open(bdir / "manifest.csv", encoding="utf-8")))
    parts, skipped, lost, warn, dropped = [], [], [], [], {}
    for r in rows:
        why = r.get("loai_bo") or r.get("hoi_lai") or ("thiếu version" if not r.get("version") else "") \
            or ("thiếu tom_tat" if r["key"].endswith(".md") and not r.get("tom_tat") else "") \
            or ("tom_tat không phải tiếng Anh" if looks_vietnamese(r.get("tom_tat", "")) else "")
        if why:
            skipped.append((r["file_goc"], why)); continue
        src = CONTENT / r["file_goc"]
        if not src.exists() and (ROOT / r["file_goc"]).exists():   # "sources/…" from the data folder itself
            src = ROOT / r["file_goc"]
        r["tieu_de"] = strip_heading_pins("# " + r["tieu_de"])[2:]   # tiêu đề lấy từ H1 có thể còn ghim `{#id}`
        if looks_vietnamese(r["tieu_de"] + " " + r.get("loai", "")):   # kho chỉ tiếng Anh (2026-11-19)
            warn.append((r["key"], f"tieu_de/loai có chữ tiếng Việt: {r['tieu_de']} · {r.get('loai', '')}"))
        key = r["key"]
        meta = {k: r[k] for k in ("version", "is_latest", "status", "platform", "doc_date")}
        if key.endswith(".md") and src.suffix == ".xlsx":   # bảng tính: mỗi sheet thành một mục có header
            text = xlsx_to_md(src)
        elif not key.endswith(".md"):                   # pdf…: đẩy nguyên file
            dst = OUT / key; dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, dst)
            parts.append({"key": key, "tokens": "", **meta}); continue
        else:
            text = src.read_text(encoding="utf-8")
        text = re.sub(r"\A---\n.*?\n---\n", "", text, flags=re.S)   # frontmatter: version… đã nằm trong khối đầu file
        text = re.sub(r"\A\s*# [^\n]*\n", "", text)     # H1 được thay bằng khối đầu file
        # `## Tên {#id}` → `## Tên` luôn; còn lại (Mermaid, :::note Source, link, ảnh, in nghiêng) trừ khi --raw.
        # Chỉ ở bản nạp, không sửa gốc. Spark đo: trang nhỏ đi khoảng 20%, kết quả sạch hơn (2026-11-24).
        text = strip_heading_pins(text) if raw else clean_source(text, dropped)
        hsize = ntok(header(r, "x" * 240, 1, 9))   # phần 1 mang tóm tắt: khối đầu dài nhất
        body_budget = BUDGET - hsize
        whole = header(r, "", 1, 1) + text.strip() + "\n"
        old = OUT / key[:-3]
        if old.is_dir():
            shutil.rmtree(old)
        if ntok(whole) <= BUDGET:
            dst = OUT / key; dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_text(whole, encoding="utf-8")
            parts.append({"key": key, "tokens": ntok(whole), **meta}); continue
        bodies = []
        if (OUT / key).exists():
            (OUT / key).unlink()
        # A document that keeps `#` headings after its title uses them as chapters ("# 5. Steps for a new project"):
        # cut and label by them first, or two chapters' steps run together under one label (kb-inside, 2026-11-25).
        top = 1 if any(not t == "" for t, _ in sections(text, 1)) else 2
        gs = group(pieces(text, body_budget, top), body_budget)
        for i, (titles, body) in enumerate(gs, 1):
            names = [t for t in dict.fromkeys(titles) if t]
            subs = [h for h in re.findall(r"(?m)^#{1,4} (.+)$", body) if h not in names and not any(h in n for n in names)]
            # tu_khoa (manifest, tuỳ chọn, cách nhau bằng ;): thuật ngữ nằm trong một mục nhưng không có trong
            # heading nào, ví dụ "ICE Score" là một dòng in đậm của Bets and Roadmapping. Phần nào chứa thì tên phần
            # mang nó; chữ của tài liệu không đổi (2026-11-14).
            terms = [t.strip() for t in (r.get("tu_khoa") or "").split(";") if t.strip()]
            subs += [t for t in terms if re.search(rf"\b{re.escape(t)}\b", body)       # nguyên cụm, đúng hoa thường:
                     and not any(t.lower() in x.lower() for x in names + subs)]       # "ICE scoring" không tính
            label = "; ".join(names + subs)   # đủ mọi mục và mục con: tên mục là thứ tìm kiếm cần thấy
            if len(label) > 240:
                label = label[:237] + "…"
            if not names:   # text before the first heading; English like the documents (was "Mở đầu", 2026-11-19)
                label = "Introduction"
            first = names[0].split(" › ")[-1] if names else "intro"
            k = f"{key[:-3]}/{i:02d}-{slug(first)}.md"
            if len(k) > 128:
                sys.exit(f"key quá 128 ký tự: {k}")
            doc = header(r, label, i, len(gs)) + body.strip() + "\n"
            bodies.append(body)
            dst = OUT / k; dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_text(doc, encoding="utf-8")
            parts.append({"key": k, "tokens": ntok(doc), **meta})
        lost += [(key, l) for l in lost_lines(text, "\n".join(bodies))]   # cắt không được làm mất chữ
    with open(bdir / ("parts.csv" if tree == "kb-mobile" else f"parts-{tree}.csv"), "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=["key", "tokens", "version", "is_latest", "status", "platform", "doc_date"])
        w.writeheader(); w.writerows(parts)
    over = [p for p in parts if p["tokens"] and int(p["tokens"]) > BUDGET]
    print(f"{len(rows)} tài liệu → {len(parts)} file; bỏ qua {len(skipped)}; vượt {BUDGET} token: {len(over)}")
    for f, why in skipped:
        print(f"  bỏ qua: {f}: {why}")
    for p in over:
        print(f"  vượt: {p['key']} ({p['tokens']})")
    if dropped:
        print(f"  dọn: bỏ {dropped.get('details', 0)} khối <details> Mermaid, {dropped.get('source_note', 0)} :::note Source")
    for k, why in warn:
        print(f"  kiểm: {k}: {why}")
    if lost:
        print(f"MẤT CHỮ: {len(lost)} dòng của bản đã dọn không có trong phần nào. Đừng upload, báo plugin:")
        for k, l in lost[:20]:
            print(f"  {k}: {l[:100]}")
        sys.exit(1)


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("batch")
    ap.add_argument("--tree", help="thư mục cây key, theo instance (mặc định: instance trong brief.yaml)")
    ap.add_argument("--budget", type=int, default=BUDGET, help="token mỗi file, kể cả khối đầu; dưới chunk_size của instance")
    ap.add_argument("--raw", action="store_true", help="chỉ bỏ ghim {#id}, không dọn Mermaid, :::note Source, link, ảnh, in nghiêng")
    a = ap.parse_args()
    BUDGET = a.budget
    main(a.batch, a.tree or brief_instance(ROOT), a.raw)
