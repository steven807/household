"""Assemble the Household PWA HTML shell from modular static source files.

Source files live under ``src/household/static/ui/``:
- ``index.template.html`` — outer HTML shell with ``{{STYLES}}``, ``{{BODY}}``, ``{{SCRIPTS}}``
- ``styles/*.css`` — stylesheets concatenated in sorted filename order
- ``body.html`` — document body markup
- ``js/*.js`` — JavaScript modules concatenated in sorted filename order

``household.web`` serves the assembled HTML in-memory with mtime caching and ETag
support, so editing any source file takes effect on browser refresh with no manual
build step. Users or CI scripts can also invoke ``python -m household.ui`` directly
to validate the assembly or write a standalone ``index.html`` file.
"""

from __future__ import annotations

import argparse
import hashlib
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

UI_DIR = Path(__file__).resolve().parent / "static" / "ui"

_CACHE: dict[Path, tuple[tuple[tuple[str, int, int], ...], str, str]] = {}


def list_ui_parts(ui_dir: Path = UI_DIR) -> list[Path]:
    """Return all source files that contribute to the assembled index.html."""
    template = ui_dir / "index.template.html"
    body = ui_dir / "body.html"
    styles = sorted((ui_dir / "styles").glob("*.css"))
    scripts = sorted((ui_dir / "js").glob("*.js"))
    parts = [template, body, *styles, *scripts]
    missing = [p for p in (template, body) if not p.is_file()]
    if missing:
        raise FileNotFoundError(f"Missing required UI source file(s): {', '.join(str(p) for p in missing)}")
    return parts


def assemble_index_html(ui_dir: Path = UI_DIR) -> str:
    """Assemble the complete standalone index.html string from modular parts."""
    template = (ui_dir / "index.template.html").read_text(encoding="utf-8")
    styles = "".join(p.read_text(encoding="utf-8") for p in sorted((ui_dir / "styles").glob("*.css")))
    body = (ui_dir / "body.html").read_text(encoding="utf-8")
    scripts = "".join(p.read_text(encoding="utf-8") for p in sorted((ui_dir / "js").glob("*.js")))
    for marker in ("{{STYLES}}", "{{BODY}}", "{{SCRIPTS}}"):
        if marker not in template:
            raise ValueError(f"Template {ui_dir / 'index.template.html'} is missing placeholder {marker}")
    return (
        template.replace("{{STYLES}}", styles, 1)
        .replace("{{BODY}}", body, 1)
        .replace("{{SCRIPTS}}", scripts, 1)
    )


def assemble_scripts_js(ui_dir: Path = UI_DIR) -> str:
    """Concatenate all UI JavaScript parts in load order (useful for syntax checking)."""
    return "".join(p.read_text(encoding="utf-8") for p in sorted((ui_dir / "js").glob("*.js")))


def get_cached_index_html(ui_dir: Path = UI_DIR) -> tuple[str, str]:
    """Return ``(html, etag)`` from an mtime+size-validated in-memory cache."""
    resolved = ui_dir.resolve()
    parts = list_ui_parts(resolved)
    signature = tuple(
        (str(p.relative_to(resolved)), st.st_mtime_ns, st.st_size)
        for p in parts
        for st in (p.stat(),)
    )
    cached = _CACHE.get(resolved)
    if cached is not None and cached[0] == signature:
        return cached[1], cached[2]

    html = assemble_index_html(resolved)
    etag = f'"{hashlib.sha256(html.encode("utf-8")).hexdigest()[:16]}"'
    _CACHE[resolved] = (signature, html, etag)
    return html, etag


def write_index_html(output_path: Path, ui_dir: Path = UI_DIR) -> Path:
    """Assemble and write the standalone index.html to ``output_path``."""
    html = assemble_index_html(ui_dir)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(html, encoding="utf-8")
    return output_path


def check_ui_syntax(ui_dir: Path = UI_DIR) -> bool:
    """Validate UI assembly and, when ``node`` is available, run ``node --check`` on the JS.

    Returns True if ``node --check`` ran and passed, or False if ``node`` was not found.
    Raises ``RuntimeError`` if ``node --check`` fails.
    """
    assemble_index_html(ui_dir)
    node = shutil.which("node")
    if not node:
        return False
    js = assemble_scripts_js(ui_dir)
    with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8", delete=True) as tmp:
        tmp.write(js)
        tmp.flush()
        proc = subprocess.run([node, "--check", tmp.name], capture_output=True, text=True)
        if proc.returncode != 0:
            raise RuntimeError(f"JavaScript syntax check failed:\n{proc.stderr or proc.stdout}")
    return True


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m household.ui",
        description="Assemble or validate the Household PWA HTML from src/household/static/ui/.",
    )
    parser.add_argument(
        "--output",
        "-o",
        type=Path,
        help="Write the assembled standalone index.html to this path.",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Validate UI assembly and (if node is installed) JavaScript syntax.",
    )
    args = parser.parse_args(argv)

    if args.check:
        ran_node = check_ui_syntax()
        parts = list_ui_parts()
        js_note = " + node --check passed" if ran_node else " (node not found; skipped JS syntax check)"
        print(f"UI assembly OK ({len(parts)} source files{js_note}).")
        if not args.output:
            return 0

    if args.output:
        out = write_index_html(args.output)
        print(f"Wrote {out} ({out.stat().st_size} bytes).")
        return 0

    # Default when called with no flags: validate and print summary
    html, etag = get_cached_index_html()
    print(f"Assembled index.html in memory ({len(html.encode('utf-8'))} bytes, ETag {etag}).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
