import pytest
from tests.bidi import get_invalid_cases
from webdriver.bidi import error

pytestmark = pytest.mark.asyncio


@pytest.mark.parametrize("value", get_invalid_cases("string"))
async def test_params_session_id_invalid_type(bidi_session, value):
    with pytest.raises(error.InvalidArgumentException):
        await bidi_session.moz.pageportal.act(
            session_id=value, action={"action": "click", "ref": "e1"}
        )


async def test_params_session_id_invalid_value(bidi_session):
    with pytest.raises(error.NoSuchFrameException):
        await bidi_session.moz.pageportal.act(
            session_id="unknown-session", action={"action": "click", "ref": "e1"}
        )


@pytest.mark.parametrize("value", get_invalid_cases("dict"))
async def test_params_action_invalid_type(bidi_session, inline, open_session, value):
    session = await open_session(url=inline("foo"))
    with pytest.raises(error.InvalidArgumentException):
        await bidi_session.moz.pageportal.act(
            session_id=session["sessionId"], action=value
        )


@pytest.mark.parametrize(
    "action",
    [
        {},
        {"action": "hover", "ref": "e1"},
        {"action": "click"},
        {"action": "click", "ref": 42},
        {"action": "fill", "ref": "e1"},
        {"action": "fill", "ref": "e1", "value": 42},
        {"action": "select", "ref": "e1"},
        {"action": "check", "ref": "e1"},
        {"action": "check", "ref": "e1", "checked": "true"},
        {"action": "press"},
        {"action": "press", "key": "Enter", "ref": 42},
        {"action": "scroll", "direction": "left"},
        {"action": "scroll", "ref": 42},
    ],
)
async def test_params_action_invalid_value(bidi_session, inline, open_session, action):
    session = await open_session(url=inline("foo"))
    with pytest.raises(error.InvalidArgumentException):
        await bidi_session.moz.pageportal.act(
            session_id=session["sessionId"], action=action
        )
