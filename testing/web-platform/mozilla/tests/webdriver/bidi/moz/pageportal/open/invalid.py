import pytest
from tests.bidi import get_invalid_cases
from webdriver.bidi import error

pytestmark = pytest.mark.asyncio


@pytest.mark.parametrize("value", get_invalid_cases("string"))
async def test_params_url_invalid_type(bidi_session, value):
    with pytest.raises(error.InvalidArgumentException):
        await bidi_session.moz.pageportal.open(url=value)


@pytest.mark.parametrize("value", get_invalid_cases("string"))
async def test_params_surface_invalid_type(bidi_session, inline, value):
    with pytest.raises(error.InvalidArgumentException):
        await bidi_session.moz.pageportal.open(url=inline("foo"), surface=value)


async def test_params_surface_invalid_value(bidi_session, inline):
    with pytest.raises(error.InvalidArgumentException):
        await bidi_session.moz.pageportal.open(url=inline("foo"), surface="window")


@pytest.mark.parametrize("value", get_invalid_cases("string"))
async def test_params_identity_invalid_type(bidi_session, inline, value):
    with pytest.raises(error.InvalidArgumentException):
        await bidi_session.moz.pageportal.open(url=inline("foo"), identity=value)


async def test_params_identity_invalid_value(bidi_session, inline):
    with pytest.raises(error.InvalidArgumentException):
        await bidi_session.moz.pageportal.open(url=inline("foo"), identity="guest")
