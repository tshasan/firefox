from typing import Any, Mapping

from webdriver.bidi.modules._module import BidiModule, command
from webdriver.bidi.undefined import UNDEFINED, Maybe


class PagePortal(BidiModule):
    prefix = "moz"

    @command
    def open(
        self,
        url: str,
        surface: Maybe[str] = UNDEFINED,
        identity: Maybe[str] = UNDEFINED,
    ) -> Mapping[str, Any]:
        return {"url": url, "surface": surface, "identity": identity}

    @command
    def list(self) -> Mapping[str, Any]:
        return {}

    @list.result
    def _list(self, result: Mapping[str, Any]) -> Any:
        assert isinstance(result["sessions"], list)
        return result["sessions"]

    @command
    def navigate(self, session_id: str, url: str) -> Mapping[str, Any]:
        return {"sessionId": session_id, "url": url}

    @command
    def read(
        self,
        session_id: Maybe[str] = UNDEFINED,
        url: Maybe[str] = UNDEFINED,
        identity: Maybe[str] = UNDEFINED,
        sufficient_length: Maybe[int] = UNDEFINED,
        just_viewport: Maybe[bool] = UNDEFINED,
    ) -> Mapping[str, Any]:
        return {
            "sessionId": session_id,
            "url": url,
            "identity": identity,
            "sufficientLength": sufficient_length,
            "justViewport": just_viewport,
        }

    @command
    def snapshot(
        self,
        session_id: str,
        max_text_length: Maybe[int] = UNDEFINED,
        just_viewport: Maybe[bool] = UNDEFINED,
    ) -> Mapping[str, Any]:
        return {
            "sessionId": session_id,
            "maxTextLength": max_text_length,
            "justViewport": just_viewport,
        }

    @command
    def find(
        self, session_id: str, query: str, role: Maybe[str] = UNDEFINED
    ) -> Mapping[str, Any]:
        return {"sessionId": session_id, "query": query, "role": role}

    @find.result
    def _find(self, result: Mapping[str, Any]) -> Any:
        assert isinstance(result["elements"], list)
        return result["elements"]

    @command
    def act(self, session_id: str, action: Mapping[str, Any]) -> Mapping[str, Any]:
        return {"sessionId": session_id, "action": action}

    @command
    def wait(
        self, session_id: str, timeout_ms: Maybe[int] = UNDEFINED
    ) -> Mapping[str, Any]:
        return {"sessionId": session_id, "timeoutMs": timeout_ms}

    @command
    def screenshot(
        self, session_id: str, ref: Maybe[str] = UNDEFINED
    ) -> Mapping[str, Any]:
        return {"sessionId": session_id, "ref": ref}

    @command
    def close(self, session_id: str) -> Mapping[str, Any]:
        return {"sessionId": session_id}
