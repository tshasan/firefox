import pytest
from tests.bidi import get_invalid_cases
from webdriver.bidi import error

pytestmark = pytest.mark.asyncio


@pytest.mark.parametrize("value", get_invalid_cases("string"))
async def test_params_session_id_invalid_type(bidi_session, value):
    with pytest.raises(error.InvalidArgumentException):
        await bidi_session.moz.pageportal.close(session_id=value)


async def test_params_session_id_invalid_value(bidi_session):
    with pytest.raises(error.NoSuchFrameException):
        await bidi_session.moz.pageportal.close(session_id="unknown-session")


async def test_closed_session(bidi_session, inline, open_session):
    session = await open_session(url=inline("foo"))
    await bidi_session.moz.pageportal.close(session_id=session["sessionId"])

    with pytest.raises(error.NoSuchFrameException):
        await bidi_session.moz.pageportal.snapshot(session_id=session["sessionId"])
