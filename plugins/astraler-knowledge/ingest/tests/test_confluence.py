import csv
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from common import confluence_ref  # noqa: E402
import confluence  # noqa: E402


def answer(version=7, body="## Scope\n\nThe limit is 12 items.\n", title="🟢 📘 [Guide] Example - Page v1.0", **over):
    d = {"id": "4242", "type": "page", "title": title, "status": "current",
         "body": {"format": "markdown", "value": body},
         "metadata": {"version": {"number": version, "createdAt": "2026-03-04T05:06:07.000Z"}}}
    d.update(over)
    return {"data": d}


def rows_of(root, batch="b1"):
    return list(csv.DictReader(open(root / "batches" / batch / "manifest.csv", encoding="utf-8")))


def test_ref_is_empty_without_a_page_id():
    assert confluence_ref({"version": "3", "nguon": "x"}) == ""
    assert confluence_ref({"version": "3", "confluence_page_id": ""}) == ""


def test_ref_carries_id_version_and_url():
    r = {"version": "7", "confluence_page_id": "4242", "source_url": "https://s.example/wiki/pages/viewpage.action?pageId=4242"}
    assert confluence_ref(r) == " · Confluence: page_id=4242 version=7 url=https://s.example/wiki/pages/viewpage.action?pageId=4242"


def test_add_page_writes_source_and_row(tmp_path):
    row = confluence.add_page(tmp_path, "b1", answer(), "prj/demo/src/confluence/guide.md", "final", site="s.example")
    src = (tmp_path / "sources/b1/confluence/4242.md").read_text(encoding="utf-8")
    assert src.endswith("## Scope\n\nThe limit is 12 items.\n")            # the body, unchanged
    assert 'confluence_page_id: "4242"' in src and "version: 7" in src
    assert json.loads((tmp_path / "sources/b1/confluence/4242.json").read_text(encoding="utf-8")) == answer()
    assert row["tieu_de"] == "[Guide] Example - Page v1.0"
    (got,) = rows_of(tmp_path)
    assert got["version"] == "7" and got["confluence_page_id"] == "4242" and got["doc_date"] == "2026-03-04"
    assert got["source_url"] == "https://s.example/wiki/pages/viewpage.action?pageId=4242"
    assert got["file_goc"] == "sources/b1/confluence/4242.md" and got["tom_tat"] == ""


def test_new_version_replaces_the_row_and_drops_the_summary(tmp_path):
    key = "prj/demo/src/confluence/guide.md"
    confluence.add_page(tmp_path, "b1", answer(), key, "final")
    m = tmp_path / "batches/b1/manifest.csv"
    m.write_text(m.read_text(encoding="utf-8").replace(",,,,,,4242", ",A summary.,,,,,4242"), encoding="utf-8")
    assert rows_of(tmp_path)[0]["tom_tat"] == "A summary."
    assert confluence.add_page(tmp_path, "b1", answer(), key, "final")["tom_tat"] == "A summary."   # same version
    assert confluence.add_page(tmp_path, "b1", answer(version=8, body="## Scope\n\nThe limit is 15 items.\n"), key, "final")["tom_tat"] == ""
    (got,) = rows_of(tmp_path)
    assert got["version"] == "8"


def test_keeps_other_rows_and_adds_columns_to_an_older_manifest(tmp_path):
    m = tmp_path / "batches/b1/manifest.csv"
    m.parent.mkdir(parents=True)
    m.write_text("file_goc,key,tieu_de,version,extra\nsources/b1/a.md,co/a.md,A,1.0,keep\n", encoding="utf-8")
    confluence.add_page(tmp_path, "b1", answer(), "co/guide.md", "draft")
    a, b = rows_of(tmp_path)
    assert a["key"] == "co/a.md" and a["extra"] == "keep" and a["confluence_page_id"] == ""
    assert b["key"] == "co/guide.md" and b["extra"] == ""


@pytest.mark.parametrize("bad", [
    answer(body=""), answer(body="<p>x</p>") | {"data": {**answer()["data"], "body": {"format": "html", "value": "<p>x</p>"}}},
    {"data": {**answer()["data"], "metadata": {}}}, {"data": {**answer()["data"], "id": "abc"}},
    {"data": {**answer()["data"], "status": "trashed"}}, {"error": True}, {"data": {**answer()["data"], "title": " "}},
])
def test_refuses_an_answer_it_cannot_trust(tmp_path, bad):
    with pytest.raises(SystemExit):
        confluence.add_page(tmp_path, "b1", bad, "co/guide.md", "final")
    assert not (tmp_path / "batches").exists()


def test_refuses_bad_key_status_and_a_key_of_another_page(tmp_path):
    with pytest.raises(SystemExit):
        confluence.add_page(tmp_path, "b1", answer(), "docs/guide.md", "final")
    with pytest.raises(SystemExit):
        confluence.add_page(tmp_path, "b1", answer(), "co/guide.md", "published")
    confluence.add_page(tmp_path, "b1", answer(), "co/guide.md", "final")
    with pytest.raises(SystemExit):
        confluence.add_page(tmp_path, "b1", {"data": {**answer()["data"], "id": "999"}}, "co/guide.md", "final")
