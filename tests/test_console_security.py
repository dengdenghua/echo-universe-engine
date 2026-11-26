from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_console_js_defines_and_uses_escape_html_and_safe_href() -> None:
    source = (ROOT / "console" / "app.js").read_text(encoding="utf-8")
    assert "function escapeHtml(" in source
    assert "function safeHref(" in source

    for unsafe in (
        "${card.id}",
        "${card.name}",
        "${card.codename",
        "${truncate(card.description)}",
        "${item.name}",
        "${urls[key]}",
        "${event.title}",
        "${event.output_path}",
        "${row.candidate.public_href}",
        "${member.id}",
        "${truncate(reason",
    ):
        assert unsafe not in source, f"Found unescaped interpolation in console/app.js: {unsafe}"


def test_nginx_static_conf_protects_console_with_csp() -> None:
    conf = (ROOT / "deploy" / "universe.echo-age.com.static.nginx.conf").read_text(encoding="utf-8")
    match = re.search(r"location\s+/console/\s*\{(.*?)\n\s*\}", conf, flags=re.DOTALL)
    assert match is not None, "Expected explicit location /console/ block"
    block = match.group(1)
    assert "proxy_pass http://127.0.0.1:8010;" in block
    assert "Content-Security-Policy" in block
    assert "script-src 'self'" in block
    assert "default-src 'none'" in block
