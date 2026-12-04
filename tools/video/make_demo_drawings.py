#!/usr/bin/env python3
"""Create three tiny, dependency-free sample drawing PDFs for the disposable demo."""
from __future__ import annotations

import argparse
import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUTPUT = REPO_ROOT / "video-output" / "sample-pdfs"


def pdf_escape(text: str) -> str:
    ascii_text = text.encode("ascii", "replace").decode("ascii")
    return ascii_text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def make_pdf(path: Path, title: str, drawing_kind: str, revision: str) -> None:
    safe_title = re.sub(r"[^A-Za-z0-9 -]", "", title)
    commands = [
        "0.8 w",
        "BT /F1 18 Tf 44 742 Td (U-TECH AUTOMATION INDUSTRIES) Tj ET",
        f"BT /F1 13 Tf 44 716 Td ({pdf_escape(safe_title)}) Tj ET",
        f"BT /F1 9 Tf 44 698 Td (TRAINING SAMPLE - NOT FOR PRODUCTION) Tj ET",
        "44 640 m 568 640 l S",
        "44 96 524 544 re S",
        "44 72 524 24 re S",
        "44 48 300 24 re S",
        "344 48 224 24 re S",
        f"BT /F1 9 Tf 52 80 Td (DRAWING: {pdf_escape(safe_title)}) Tj ET",
        f"BT /F1 9 Tf 352 56 Td (REV {pdf_escape(revision)}   SCALE: NTS) Tj ET",
    ]
    if drawing_kind == "assembly":
        commands += [
            "150 340 320 180 re S",
            "185 375 70 110 re S",
            "365 375 70 110 re S",
            "255 405 110 40 re S",
            "160 420 20 20 re S",
            "425 420 20 20 re S",
            "150 550 m 470 550 l S",
            "150 545 m 150 565 l S",
            "470 545 m 470 565 l S",
            "BT /F1 10 Tf 270 558 Td (320 mm) Tj ET",
            "BT /F1 10 Tf 160 300 Td (ASSEMBLY VIEW - 4 MOUNTING POINTS) Tj ET",
        ]
    elif drawing_kind == "subpart":
        commands += [
            "105 385 400 92 re S",
            "145 420 52 24 re S",
            "413 420 52 24 re S",
            "105 500 m 505 500 l S",
            "105 495 m 105 515 l S",
            "505 495 m 505 515 l S",
            "BT /F1 10 Tf 290 508 Td (400 mm) Tj ET",
            "BT /F1 10 Tf 150 360 Td (SUBPART - FINISH MACHINED FACES) Tj ET",
        ]
    else:
        commands += [
            "185 340 225 195 re S",
            "185 340 65 195 re S",
            "320 375 35 35 re S",
            "320 465 35 35 re S",
            "130 340 m 185 340 l S",
            "130 535 m 185 535 l S",
            "130 340 m 130 535 l S",
            "BT /F1 10 Tf 96 426 Td (195 mm) Tj ET",
            "BT /F1 10 Tf 250 315 Td (BRACKET - CHECK 2 HOLE CENTRES) Tj ET",
        ]
    commands += [
        "BT /F1 9 Tf 54 130 Td (Material: MS | Units: mm | Dimensions are illustrative for training.) Tj ET",
        "BT /F1 9 Tf 54 112 Td (Verify the approved customer drawing before any real production.) Tj ET",
    ]
    content = ("\n".join(commands) + "\n").encode("ascii")
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Length " + str(len(content)).encode("ascii") + b" >>\nstream\n" + content + b"endstream",
    ]
    result = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for number, body in enumerate(objects, start=1):
        offsets.append(len(result))
        result.extend(f"{number} 0 obj\n".encode("ascii"))
        result.extend(body)
        result.extend(b"\nendobj\n")
    xref_offset = len(result)
    result.extend(f"xref\n0 {len(objects) + 1}\n".encode("ascii"))
    result.extend(b"0000000000 65535 f \n")
    for offset in offsets[1:]:
        result.extend(f"{offset:010d} 00000 n \n".encode("ascii"))
    result.extend(
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n".encode("ascii")
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(result)


def generate_drawings(output: Path) -> list[Path]:
    drawings = [
        ("assembly-drawing.pdf", "BRACKET ASSEMBLY", "assembly", "A"),
        ("subpart-drawing.pdf", "BRACKET SUBPART", "subpart", "B"),
        ("bracket-drawing.pdf", "MACHINED BRACKET", "bracket", "C"),
    ]
    paths: list[Path] = []
    for filename, title, kind, revision in drawings:
        path = output / filename
        make_pdf(path, title, kind, revision)
        paths.append(path)
    return paths


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", default=str(DEFAULT_OUTPUT))
    args = parser.parse_args()
    output = Path(args.output_dir).expanduser().resolve()
    for path in generate_drawings(output):
        print(path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
