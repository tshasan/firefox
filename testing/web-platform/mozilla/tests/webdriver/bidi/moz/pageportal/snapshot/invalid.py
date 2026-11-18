import pytest
from tests.bidi import get_invalid_cases
from webdriver.bidi import error

pytestmark = pytest.mark.asyncio


@pytest.mark.parametrize("value", get_invalid_cases("string"))
async def test_params_session_id_invalid_type(bidi_session, value):
    with pytest.raises(error.InvalidArgumentException):
        await bidi_session.moz.pageportal.snapshot(session_id=value)


async def test_params_session_id_invalid_value(bidi_session):
    with pytest.raises(error.NoSuchFrameException):
        await bidi_session.moz.pageportal.snapshot(session_id="unknown-session")


@pytest.mark.parametrize("value", get_invalid_cases("number"))
async def test_params_max_text_length_invalid_type(
    bidi_session, inline, open_session, value
):
    session = await open_session(url=inline("foo"))
    with pytest.raises(error.InvalidArgumentException):
        await bidi_session.moz.pageportal.snapshot(
            session_id=session["sessionId"], max_text_length=value
        )


@pytest.mark.parametrize("value", [-1, 1.5])
async def test_params_max_text_length_invalid_value(
    bidi_session, inline, open_session, value
):
    session = await open_session(url=inline("foo"))
    with pytest.raises(error.InvalidArgumentException):
        await bidi_session.moz.pageportal.snapshot(
            session_id=session["sessionId"], max_text_length=value
        )


@pytest.mark.parametrize("value", get_invalid_cases("boolean"))
async def test_params_just_viewport_invalid_type(
    bidi_session, inline, open_session, value
):
    session = await open_session(url=inline("foo"))
    with pytest.raises(error.InvalidArgumentException):
        await bidi_session.moz.pageportal.snapshot(
            session_id=session["sessionId"], just_viewport=value
        )
