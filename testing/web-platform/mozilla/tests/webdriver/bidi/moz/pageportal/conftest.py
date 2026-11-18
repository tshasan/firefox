import pytest_asyncio

from bidi.support.moz import Moz


@pytest_asyncio.fixture(autouse=True)
async def setup_moz_bidi(bidi_session):
    bidi_session.moz = Moz(bidi_session)
    yield


@pytest_asyncio.fixture
async def open_session(bidi_session):
    session_ids = []

    async def _open_session(**kwargs):
        session = await bidi_session.moz.pageportal.open(**kwargs)
        session_ids.append(session["sessionId"])
        return session

    yield _open_session

    for session_id in session_ids:
        try:
            await bidi_session.moz.pageportal.close(session_id=session_id)
        except Exception:
            pass
