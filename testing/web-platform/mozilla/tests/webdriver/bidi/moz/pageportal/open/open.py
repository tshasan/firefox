import pytest

pytestmark = pytest.mark.asyncio

PAGE = """
<p id="status">Not clicked</p>
<button onclick="document.getElementById('status').textContent = 'Clicked'">
  Press me
</button>
"""


async def test_open_snapshot_act_close(bidi_session, inline, open_session):
    url = inline(PAGE)

    session = await open_session(url=url, surface="tab")
    assert session["url"] == url
    assert session["surface"] == "tab"

    sessions = await bidi_session.moz.pageportal.list()
    assert session["sessionId"] in [s["sessionId"] for s in sessions]

    snapshot = await bidi_session.moz.pageportal.snapshot(
        session_id=session["sessionId"]
    )
    assert "Not clicked" in snapshot["text"]
    buttons = [
        element
        for element in snapshot["elements"]
        if element["role"] == "button" and element["name"] == "Press me"
    ]
    assert len(buttons) == 1

    result = await bidi_session.moz.pageportal.act(
        session_id=session["sessionId"],
        action={"action": "click", "ref": buttons[0]["ref"]},
    )
    assert result["ok"] is True
    assert result["navigated"] is False

    snapshot = await bidi_session.moz.pageportal.snapshot(
        session_id=session["sessionId"]
    )
    assert "Clicked" in snapshot["text"]
    assert "Not clicked" not in snapshot["text"]

    await bidi_session.moz.pageportal.close(session_id=session["sessionId"])

    sessions = await bidi_session.moz.pageportal.list()
    assert session["sessionId"] not in [s["sessionId"] for s in sessions]
