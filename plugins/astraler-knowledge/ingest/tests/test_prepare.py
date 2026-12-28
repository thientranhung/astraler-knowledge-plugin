"""prepare.py: how a long section is cut. Needs tiktoken: uv run --with pytest --with pyyaml --with tiktoken pytest …"""
import importlib
import sys
from pathlib import Path

import pytest

pytest.importorskip("tiktoken")
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))


@pytest.fixture
def prepare(tmp_path, monkeypatch):
    (tmp_path / "brief.yaml").write_text("instance: kb-test\n")
    monkeypatch.setenv("ASTRALER_KNOWLEDGE_ROOT", str(tmp_path))
    sys.modules.pop("prepare", None)
    return importlib.import_module("prepare")


def test_a_heading_stays_with_the_table_below_it(prepare):
    table = lambda name: "| Field | Rule |\n|---|---|\n" + "\n".join(f"| {name} {i} | value {i} |" for i in range(30))
    text = "## Campaigns\n\n" + "\n\n".join(f"#### SUB-{n}\n\n{table(f'SUB-{n}')}" for n in range(1, 6))
    parts = [b for _, b in prepare.pieces(text, 400)]
    assert len(parts) > 1
    for b in parts:
        assert not prepare._is_heading(prepare.blocks(b)[-1])
    for n in range(1, 6):
        part = next(b for b in parts if f"| SUB-{n} 0 |" in b)
        assert part.index(f"#### SUB-{n}") < part.index(f"| SUB-{n} 0 |")
    assert not prepare._is_heading(parts[0])
