"""Run: uv run --with pytest pytest -q plugins/astraler-knowledge/ingest/tests

Only `common` is imported: the other scripts resolve the data folder at import time, and eval.py and
upload.py talk to Cloudflare. No network, no Keychain.
"""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import common  # noqa: E402


def data_dir(p: Path) -> Path:
    p.mkdir(parents=True, exist_ok=True)
    (p / "brief.yaml").write_text("instance: test\n", encoding="utf-8")
    return p


@pytest.fixture(autouse=True)
def clean(tmp_path, monkeypatch):
    monkeypatch.delenv("ASTRALER_KNOWLEDGE_ROOT", raising=False)
    monkeypatch.delenv("ASTRA_KNOWLEDGE_ROOT", raising=False)
    (tmp_path / "cwd").mkdir()
    monkeypatch.chdir(tmp_path / "cwd")


def test_new_env_wins_over_everything(tmp_path, monkeypatch):
    new, old = data_dir(tmp_path / "new"), data_dir(tmp_path / "old")
    data_dir(Path.cwd())
    data_dir(Path.cwd() / "knowledge" / "ai-search")
    monkeypatch.setenv("ASTRALER_KNOWLEDGE_ROOT", str(new))
    monkeypatch.setenv("ASTRA_KNOWLEDGE_ROOT", str(old))
    assert common.knowledge_root() == new.resolve()


def test_old_env_still_read_and_beats_cwd(tmp_path, monkeypatch):
    old = data_dir(tmp_path / "old")
    data_dir(Path.cwd())
    monkeypatch.setenv("ASTRA_KNOWLEDGE_ROOT", str(old))
    assert common.knowledge_root() == old.resolve()


def test_cwd_then_knowledge_ai_search_then_ai_search():
    cwd = Path.cwd()
    c = data_dir(cwd / "ai-search")
    assert common.knowledge_root() == c.resolve()
    b = data_dir(cwd / "knowledge" / "ai-search")
    assert common.knowledge_root() == b.resolve()
    data_dir(cwd)
    assert common.knowledge_root() == cwd.resolve()


def test_env_without_brief_stops_instead_of_falling_back(tmp_path, monkeypatch):
    (tmp_path / "empty").mkdir()
    old = data_dir(tmp_path / "old")
    monkeypatch.setenv("ASTRALER_KNOWLEDGE_ROOT", str(tmp_path / "empty"))
    monkeypatch.setenv("ASTRA_KNOWLEDGE_ROOT", str(old))
    with pytest.raises(SystemExit) as e:
        common.knowledge_root()
    assert "ASTRALER_KNOWLEDGE_ROOT" in str(e.value)


def test_a_brief_yaml_folder_is_not_a_data_folder():
    (Path.cwd() / "brief.yaml").mkdir()
    with pytest.raises(SystemExit):
        common.knowledge_root()


def test_nothing_found_is_a_clear_error(tmp_path, monkeypatch):
    monkeypatch.setenv("ASTRALER_KNOWLEDGE_ROOT", str(tmp_path / "missing"))
    with pytest.raises(SystemExit) as e:
        common.knowledge_root()
    msg = str(e.value)
    assert "brief.yaml" in msg and "ASTRALER_KNOWLEDGE_ROOT" in msg


def test_strip_heading_pins():
    src = ("## Market Power {#mp}\n"
           "Text with {#not-a-heading} stays.\n"
           "### SoV (Share of Voice)   {#sov}\n"
           "```md\n## In code {#keep}\n```\n"
           "#### Plain heading\n"
           "~~~\n# Tilde fence {#keep2}\n~~~\n"
           "# H1 {#top}")
    assert common.strip_heading_pins(src) == (
        "## Market Power\n"
        "Text with {#not-a-heading} stays.\n"
        "### SoV (Share of Voice)\n"
        "```md\n## In code {#keep}\n```\n"
        "#### Plain heading\n"
        "~~~\n# Tilde fence {#keep2}\n~~~\n"
        "# H1")


def pages(n_items, per=50, fail=None):
    """A fake paged listing of n_items; `fail` maps page -> list of responses to return before the real one."""
    fail = {k: list(v) for k, v in (fail or {}).items()}
    def fetch(page):
        if fail.get(page):
            x = fail[page].pop(0)
            if isinstance(x, Exception):
                raise x
            return x
        res = [{"key": f"k{i}"} for i in range((page - 1) * per, min(page * per, n_items))]
        return {"success": True, "result": res, "result_info": {"total_count": n_items}}
    return fetch


def test_list_all_pages_whole():
    assert len(common.list_all_pages(pages(120), sleep=lambda s: None)) == 120
    assert len(common.list_all_pages(pages(100), sleep=lambda s: None)) == 100


def test_list_all_pages_retries_failed_page_instead_of_stopping():
    """A 429 or empty error page used to end the listing early (1100 of 2702)."""
    f = pages(120, fail={2: [{"success": False, "result": [], "errors": [{"message": "rate limited"}]},
                             ConnectionError("reset")]})
    assert len(common.list_all_pages(f, sleep=lambda s: None)) == 120


def test_list_all_pages_gives_up_loudly():
    f = pages(120, fail={2: [{"success": False, "result": []}] * 5})
    with pytest.raises(common.ListingError):
        common.list_all_pages(f, sleep=lambda s: None)


def test_list_all_pages_refuses_count_mismatch():
    def fetch(page):   # items deleted during listing: short page, total still says 120
        return {"success": True, "result": [{"key": "x"}] * (50 if page == 1 else 10),
                "result_info": {"total_count": 120}}
    with pytest.raises(common.ListingError):
        common.list_all_pages(fetch, sleep=lambda s: None)
