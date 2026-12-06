"""The Kan sync loop's behaviour, with a fake API and a stop event."""

import threading

from pipeline.main import kan_loop


class Api:
    def __init__(self, replies):
        self.replies, self.calls = list(replies), 0

    def kan_sync(self):
        self.calls += 1
        r = self.replies.pop(0) if self.replies else {"ok": True, "changes": 0}
        if isinstance(r, Exception):
            raise r
        return r


def run(api, stop_after):
    stop = threading.Event()
    t = threading.Thread(target=kan_loop, args=(api, 0.01, stop))
    t.start()
    while api.calls < stop_after and t.is_alive():
        pass
    stop.set()
    t.join(1)
    return t


def test_stops_for_good_when_kan_is_not_set_up():
    api = Api([None])
    t = run(api, 1)
    assert not t.is_alive() and api.calls == 1


def test_keeps_going_through_errors():
    api = Api([RuntimeError("down"), {"ok": False, "error": "401"}, {"ok": True, "changes": 2}])
    run(api, 4)
    assert api.calls >= 4
