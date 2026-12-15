"""Generates small, synthetic Arabic legal test documents (not NCAR content).

Run through scripts/generate-fixtures.sh (inside a throwaway Docker container).
Outputs to /out: text-ar.pdf, scanned-ar.pdf, law-ar.docx, law-ar.html, not-a-document.bin
"""
import io
import os

import arabic_reshaper
import img2pdf
from bidi import get_display
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from PIL import Image, ImageDraw, ImageFont, features
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

OUT = "/out"
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"  # Arabic + Latin + presentation forms

PAGES = [
    [
        "نظام الاختبار التجريبي",
        "الباب الأول",
        "الأحكام العامة",
        "المادة الأولى:",
        "يسمى هذا النظام نظام الاختبار التجريبي.",
        "المادة الثانية:",
        "يعمل بهذا النظام بعد مائة وثمانين يوما من تاريخ نشره.",
    ],
    [
        "الباب الثاني",
        "أحكام ختامية",
        "المادة (٣)",
        "تصدر اللائحة التنفيذية لهذا النظام خلال تسعين يوما.",
        "المادة 4 -",
        "يلغي هذا النظام كل ما يتعارض معه من أحكام.",
    ],
]


def text_pdf(path: str) -> None:
    """Text-layer PDF written the way real Arabic PDFs usually are: shaped presentation forms
    (U+FExx) stored in visual order. Extraction must restore logical order and base letters."""
    pdfmetrics.registerFont(TTFont("Naskh", FONT))
    c = canvas.Canvas(path, pagesize=A4, invariant=1)
    c.setTitle("fixture")
    for lines in PAGES:
        y = 780
        for line in lines:
            c.setFont("Naskh", 14)
            c.drawRightString(550, y, get_display(arabic_reshaper.reshape(line)))
            y -= 32
        c.showPage()
    c.save()


def scanned_pdf(path: str) -> None:
    """Image-only PDF (no text layer) with properly shaped Arabic, like a scanned gazette page."""
    assert features.check("raqm"), "Pillow needs libraqm for Arabic shaping"
    font = ImageFont.truetype(FONT, 56, layout_engine=ImageFont.Layout.RAQM)
    images = []
    for lines in PAGES:
        img = Image.new("L", (2480, 3508), 255)  # A4 at 300 dpi
        draw = ImageDraw.Draw(img)
        y = 220
        for line in lines:
            draw.text((2280, y), line, font=font, fill=0, anchor="ra", direction="rtl", language="ar")
            y += 130
        buf = io.BytesIO()
        img.save(buf, format="PNG", dpi=(300, 300))
        images.append(buf.getvalue())
    with open(path, "wb") as f:
        f.write(img2pdf.convert(images))


def docx(path: str) -> None:
    doc = Document()
    for lines in PAGES:
        for line in lines:
            p = doc.add_paragraph(line)
            p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    doc.save(path)


def html(path: str) -> None:
    body = "\n".join(f"<p>{line}</p>" for lines in PAGES for line in lines)
    with open(path, "w", encoding="utf-8") as f:
        f.write(
            '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>x</title>'
            "<style>p{color:red}</style><script>var hidden = 'لا يظهر';</script></head>"
            f"<body><nav>قائمة التنقل</nav><main>{body}</main><footer>تذييل</footer></body></html>"
        )


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    text_pdf(f"{OUT}/text-ar.pdf")
    scanned_pdf(f"{OUT}/scanned-ar.pdf")
    docx(f"{OUT}/law-ar.docx")
    html(f"{OUT}/law-ar.html")
    with open(f"{OUT}/not-a-document.bin", "wb") as f:
        f.write(b"\x7fELF\x02\x01\x01" + bytes(64))
    print("fixtures written:", sorted(os.listdir(OUT)))
