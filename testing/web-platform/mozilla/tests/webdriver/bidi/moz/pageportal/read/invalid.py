import pytest
from tests.bidi import get_invalid_cases
from webdriver.bidi import error

pytestmark = pytest.mark.asyncio


async def test_params_missing_target(bidi_session):
    with pytest.raises(error.InvalidArgumentException):
        await bidi_session.moz.pageportal.read()


@pytest.mark.parametrize("value", get_invalid_cases("string"))
async def test_params_session_id_invalid_type(bidi_session, value):
    with pytest.raises(error.InvalidArgumentException):
        await bidi_session.moz.pageportal.read(session_id=value)


async def test_params_session_id_invalid_value(bidi_session):
    with pytest.raises(error.NoSuchFrameException):
        await bidi_session.moz.pageportal.read(session_id="unknown-session")


async def test_params_session_id_with_url(bidi_session, inline, open_session):
    url = inline("foo")
    session = await open_session(url=url)
    with pytest.raises(error.InvalidArgumentException):
        await bidi_session.moz.pageportal.read(
            session_id=session["sessionId"], url=url, identity="isolated"
        )


@pytest.mark.parametrize("value", get_invalid_cases("string"))
async def test_params_url_invalid_type(bidi_session, value):
    with pytest.raises(error.InvalidArgumentException):
        await bidi_session.moz.pageportal.read(url=value, identity="isolated")


@pytest.mark.parametrize("value", [None, "guest"])
async def test_params_identity_invalid_value(bidi_session, inline, value):
    with pytest.raises(error.InvalidArgumentException):
        await bidi_session.moz.pageportal.read(url=inline("foo"), identity=value)


@pytest.mark.parametrize("value", get_invalid_cases("number"))
async def test_params_sufficient_length_invalid_type(bidi_session, inline, value):
    with pytest.raises(error.InvalidArgumentException):
        await bidi_session.moz.pageportal.read(
            url=inline("foo"), identity="isolated", sufficient_length=value
        )


@pytest.mark.parametrize("value", get_invalid_cases("boolean"))
async def test_params_just_viewport_invalid_type(bidi_session, inline, value):
    with pytest.raises(error.InvalidArgumentException):
        await bidi_session.moz.pageportal.read(
            url=inline("foo"), identity="isolated", just_viewport=value
        )
