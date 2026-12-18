"""Shared HTML layout for standalone scanner reports."""

from html import escape
from pathlib import Path


REPORT_STYLE = Path(__file__).with_name("report.css").read_text(encoding="utf-8")


def report_page(title, content, *, description="", script=""):
    subtitle = f"<p>{escape(description)}</p>" if description else ""
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{escape(title)}</title>
<style>{REPORT_STYLE}</style>
</head>
<body>
<header><div class="wrap hero"><div><h1>{escape(title)}</h1>{subtitle}</div></div></header>
<main class="wrap">
{content}
</main>
{script}
</body>
</html>"""
