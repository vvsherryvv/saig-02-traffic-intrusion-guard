"""Validate browser entry points without loading offline model weights."""

from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class Resources(HTMLParser):
    def __init__(self):
        super().__init__()
        self.paths = []

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "link"):
            for key, value in attrs:
                if key in ("href", "src") and value.startswith("/static/"):
                    self.paths.append(value.removeprefix("/static/"))


def test_browser_entry_points():
    resources = Resources()
    resources.feed((ROOT / "frontend/index.html").read_text())
    assert "src/main.js" in resources.paths
    for path in resources.paths:
        assert (ROOT / "frontend" / path).is_file(), path


def test_module_dependencies_exist():
    import re

    for module in (ROOT / "frontend/src").rglob("*.js"):
        for path in re.findall(r'from\s+"(\.[^"]+)"', module.read_text()):
            assert (module.parent / path).is_file(), (module, path)


def test_single_browser_entry():
    assert (ROOT / "frontend/index.html").is_file()
    assert not (ROOT / "static/index.html").exists()
