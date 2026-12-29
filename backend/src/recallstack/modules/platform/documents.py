"""Bounded, local-only extraction. Never send the original file to an LLM."""

import io
import re
import zipfile

from defusedxml import ElementTree
from pypdf import PdfReader

PDF = "application/pdf"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
TEXT = "text/plain"


def extract(document: bytes, media: str) -> dict[str, str]:
    if media == PDF:
        if not document.startswith(b"%PDF-"):
            raise ValueError
        reader = PdfReader(io.BytesIO(document), strict=True)
        if reader.is_encrypted or len(reader.pages) > 12:
            raise ValueError
        lines = "\n".join(page.extract_text()[:20000] for page in reader.pages)
    elif media == DOCX:
        with zipfile.ZipFile(io.BytesIO(document)) as archive:
            with archive.open("word/document.xml") as stream:
                data = stream.read(2000001)
            if len(data) > 2000000:
                raise ValueError
            root = ElementTree.fromstring(data)
            lines = "\n".join("".join(p.itertext()) for p in root.iter() if p.tag.endswith("}p"))
    else:
        lines = document.decode("utf-8-sig")
        if "\x00" in lines:
            raise ValueError
    lines = lines[:80000].strip()
    if not lines:
        return {}
    fields = {}
    first = lines.splitlines()[0].strip()
    if 2 <= len(first) <= 100 and all(c.isalpha() or c in " .'-" for c in first):
        fields["name"] = first
    if email := re.search(r"[\w.+-]{1,64}@[\w.-]{1,180}\.[A-Za-z]{2,12}\b", lines):
        fields["email"] = email[0]
    for candidate in re.finditer(r"(?<!\w)\+?\d[\d ().-]{7,28}\d(?!\w)", lines):
        if 9 <= sum(c.isdigit() for c in candidate[0]) <= 15:
            fields["phone"] = candidate[0]
            break
    return fields
