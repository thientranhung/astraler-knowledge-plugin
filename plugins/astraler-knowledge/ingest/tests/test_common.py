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
