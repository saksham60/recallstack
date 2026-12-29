import io
import zipfile
from uuid import uuid4

import pytest
from pydantic import ValidationError

from recallstack.modules.platform.documents import DOCX, TEXT, extract, isolated
from recallstack.modules.platform.jobs import Update, safe_link
from recallstack.modules.platform.learn import LabState, simulate
from recallstack.modules.platform.worker import Posting, Snapshot, validate


def test_untrusted_destinations_and_statuses():
    assert safe_link("https://example.org/job", ["example.org"])
    for url in (
        "http://example.org/x",
        "https://example.org@evil.org/x",
        "https://example.org.evil.org/x",
        "https://example.org:7000/",
        "https://[bad",
    ):
        assert not safe_link(url, ["example.org"])
    for v in ({"eventType": "submitted_confirmed"}, {"origin": "provider", "eventType": "offer"}):
        with pytest.raises(ValidationError):
            Update.model_validate({"eventKey": str(uuid4()), **v})


def test_incomplete_snapshots_never_authorize_closures():
    item = Posting(id=1, title="Engineer", content="A", absolute_url="https://example.org/job")
    for rows, n in (([], 0), ([item], 2), ([item, item], 2)):
        with pytest.raises(ValueError):
            validate(Snapshot(jobs=rows, meta={"total": n}), ["example.org"])
    validate(Snapshot(jobs=[item], meta={"total": 1}), ["example.org"])


def test_extract_document_and_review_suggestions():
    bio = "Example Candidate\nme@example.org\n+91-9876543210"
    assert extract(bio.encode(), TEXT)["name"] == "Example Candidate"
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as output:
        output.writestr("word/document.xml", f'<w:doc xmlns:w="word"><w:p>{bio}</w:p></w:doc>')
    assert isolated(buf.getvalue(), DOCX)["phone"] == "+91-9876543210"


def test_comparator_and_value_propagation():
    result = simulate("eviction-strategy", LabState())
    assert result["fifo"][-1]["evicted"] == "A"
    assert result["lru"][-1]["evicted"] == "B"
    assert simulate("short-links", LabState(rps=50000, hitRate=0.9))["readsPerSecond"] == 5000
    assert simulate("gridworld", LabState(steps=5))["values"][0] == 0
    assert simulate("gridworld", LabState(steps=6))["values"][0] == pytest.approx(0.9**5)
