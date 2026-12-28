"""Backstep kit for Python 3.10 or newer. One file, no packages.

    from backstep import trace, step

    @trace(agent="my-agent", version="1.2")
    def answer(question):
        with step("search", type="tool", input=question) as s:
            s.output = search(question)
        return reply(s.output)

Set BACKSTEP_KEY (and BACKSTEP_URL if you changed the port) before starting your agent.
If Backstep is closed, your agent works as normal.

Works with normal, async and generator functions. A new thread does not know which run it belongs to.
To include its steps, start it with: contextvars.copy_context().run(your_function)
"""
import atexit
import contextvars
import dataclasses
import functools
import inspect
import json
import math
import os
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
from collections import deque

__all__ = ["configure", "trace", "step", "flush"]

_settings = {"url": None, "key": None, "agent": None, "version": None}
_active = contextvars.ContextVar("backstep_active", default=None)  # the _Step that is working now


def _current():
    """The step that is working now. A step can stay marked as active after it ended, for example in an unfinished stream."""
    found = _active.get()
    while found and (found.ended or found.root.ended):
        found = found.parent
    return found


def configure(url=None, key=None, agent=None, version=None):
    """Changes only the settings you give."""
    for name, value in (("url", url), ("key", key), ("agent", agent), ("version", version)):
        if value is not None:
            _settings[name] = value
    _sender.retry_now()


def trace(agent=None, version=None, name=None, conversation_id=None, tags=None):
    """Records each call of a function as one run."""
    if callable(agent):  # used as @trace without brackets
        return trace()(agent)

    def decorate(function):
        inner = getattr(function, "func", None)  # functools.partial has no name of its own
        label = str(name or getattr(function, "__name__", None) or getattr(inner, "__name__", None) or type(function).__name__)

        def begin(args, kwargs):
            data = _arguments(function, args, kwargs)
            if _current():
                return _Step(label, "agent", data)
            run = {
                "id": str(uuid.uuid4()), "name": label, "agent": _text(agent or _settings["agent"] or "my-agent"),
                "version": _text(version or _settings["version"]), "conversation_id": _text(conversation_id),
                "tags": [_text(tag) for tag in tags] if isinstance(tags, (list, tuple, set)) else None,
                "status": "running", "start_us": _now(), "input": _snapshot(data),
            }
            _sender.add("runs", run, urgent=True)
            return _Step(label, "agent", data, run=run)

        if inspect.isasyncgenfunction(function):
            @functools.wraps(function)
            async def wrapper(*args, **kwargs):
                root, items, source = begin(args, kwargs), [], function(*args, **kwargs)
                inside = _Inside(root.enter())
                resume, value = source.asend, None
                try:
                    while True:
                        with inside:
                            try:
                                item = await resume(value)
                            except StopAsyncIteration:
                                break
                        items.append(item)
                        try:
                            resume, value = source.asend, (yield item)
                        except GeneratorExit:
                            raise
                        except BaseException as error:  # the caller threw it in, so the function must see it
                            resume, value = source.athrow, error
                except BaseException as error:
                    try:
                        with inside:
                            await source.aclose()
                    finally:
                        root.finish(None if isinstance(error, GeneratorExit) else error, items)
                    raise
                root.finish(None, items)
        elif inspect.isgeneratorfunction(function):
            @functools.wraps(function)
            def wrapper(*args, **kwargs):
                root, items, source = begin(args, kwargs), [], function(*args, **kwargs)
                inside = _Inside(root.enter())
                resume, value = source.send, None
                try:
                    while True:
                        with inside:
                            try:
                                item = resume(value)
                            except StopIteration as end:
                                result = end.value
                                break
                        items.append(item)
                        try:
                            resume, value = source.send, (yield item)
                        except GeneratorExit:
                            raise
                        except BaseException as error:  # the caller threw it in, so the function must see it
                            resume, value = source.throw, error
                except BaseException as error:
                    try:
                        with inside:
                            source.close()
                    finally:
                        root.finish(None if isinstance(error, GeneratorExit) else error, items)
                    raise
                root.finish(None, items)
                return result
        elif inspect.iscoroutinefunction(function):
            @functools.wraps(function)
            async def wrapper(*args, **kwargs):
                with begin(args, kwargs) as root:
                    result = await function(*args, **kwargs)
                    root.output = result
                    return result
        else:
            @functools.wraps(function)
            def wrapper(*args, **kwargs):
                with begin(args, kwargs) as root:
                    result = function(*args, **kwargs)
                    root.output = result
                    return result
        return wrapper

    return decorate


class _Inside:
    """Makes a run active only while its generator works, not while the caller uses each item."""

    def __init__(self, active):
        self.active = active

    def __enter__(self):
        self.outer = _active.get()
        _active.set(self.active)

    def __exit__(self, *_details):
        self.active = _active.get()
        _active.set(self.outer)


def step(name, type="other", input=None, model=None, provider=None):
    """Records one step of the current run. Use it with `with` or `async with`."""
    return _Step(name, type, input, model=model, provider=provider)


class _Step:
    def __init__(self, name, type, input, model=None, provider=None, run=None):
        self.output = None
        self.tokens_in = None
        self.tokens_out = None
        self.cost = None
        self._extra = {}
        self._run = run
        self._base = {"name": _text(name), "type": type, "input": input, "model": _text(model), "provider": _text(provider)}
        self._shown = False  # Backstep has heard of this step
        self.parent = None
        self.root = self
        self.ended = False

    def set(self, key, value):
        """Adds any extra detail to the step."""
        self._extra[key] = value

    def enter(self):
        """Prepares the step and returns the value that marks it as active."""
        parent = None if self._run else _current()
        if not self._run and not parent:
            self._base = None  # outside a run, so there is nothing to record
            return None
        self.parent = parent
        self.root = parent.root if parent else self
        self._base.update(
            id=str(uuid.uuid4()), run_id=parent._base["run_id"] if parent else self._run["id"], parent_id=parent._base["id"] if parent else None,
            start_us=_now(), input=_snapshot(self._base["input"]))
        return self

    def _show_parents(self):
        """Steps are sent when they end, so tell Backstep about the ones above that are still working."""
        above = self.parent
        while above and not above._shown:
            above._shown = True
            _sender.add("steps", {**above._base, "input": None, "status": "running"})
            above = above.parent

    def finish(self, error, output):
        if not self._base:
            return
        if isinstance(error, SystemExit) and not error.code:
            error = None  # a normal exit
        end = {"status": "error" if error else "ok", "end_us": _now(), "output": _snapshot(output), "error": _describe(error) if error else None}
        details = {
            "tokens_in": _number(self.tokens_in, int), "tokens_out": _number(self.tokens_out, int), "cost": _number(self.cost, float),
            "attributes": _snapshot(self._extra)}
        self._show_parents()
        self._shown = self.ended = True
        _sender.add("steps", {**self._base, **end, **details})
        if self._run:
            _sender.add("runs", {**self._run, **end})

    def __enter__(self):
        self._outer = _current()
        if self.enter():
            _active.set(self)
        return self

    def __exit__(self, _type, error, _traceback):
        # An old stream may end while something else is active. Leave that alone.
        active = _active.get()
        while active and active is not self:
            active = active.parent
        if active:
            _active.set(self._outer)
        self.finish(error, self.output)
        return False

    async def __aenter__(self):
        return self.__enter__()

    async def __aexit__(self, *details):
        return self.__exit__(*details)


def _arguments(function, args, kwargs):
    """One argument is recorded as itself, several as a dictionary of names."""
    try:
        bound = inspect.signature(function).bind(*args, **kwargs)
        bound.apply_defaults()
        values = dict(bound.arguments)
    except (TypeError, ValueError):
        values = {str(i): value for i, value in enumerate(args)} | kwargs
    if next(iter(values), None) in ("self", "cls"):
        values.pop(next(iter(values)))
    if not values:
        return None
    return next(iter(values.values())) if len(values) == 1 else values


_time_lock = threading.Lock()
_last_time = 0


def _now():
    """Microseconds since 1970. Always increases, so steps keep their order."""
    global _last_time
    with _time_lock:
        _last_time = max(_last_time + 1, time.time_ns() // 1000)
        return _last_time


def _text(value):
    try:
        return None if value is None else str(value)
    except Exception:
        return None


def _number(value, kind):
    """The value as a number the server accepts, or None."""
    try:
        number = kind(value)
        return number if math.isfinite(number) and number >= 0 else None
    except Exception:
        return None


def _describe(error):
    try:
        return f"{type(error).__name__}: {error}"
    except Exception:
        return type(error).__name__


_MAX_TEXT = 1_000_100  # slightly above the server's limit, so the server marks the step as cut


def _snapshot(value):
    """Copies a value into something that can always be written as JSON. Never raises."""
    try:
        copy = _plain(value, (), [_MAX_TEXT])
        if isinstance(copy, (dict, list)):
            text = json.dumps(copy, ensure_ascii=False)
            return text[:_MAX_TEXT] if len(text) > _MAX_TEXT else copy
        return copy
    except Exception:
        return "[could not be recorded]"


_FULL = "[not recorded: too much data]"


def _plain(value, parents, room):
    """`room` holds the number of characters left. Without it, objects that link to each other would grow without end."""
    if room[0] <= 0:
        return _FULL
    room[0] -= len(value) + 4 if isinstance(value, str) else 4
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, str):
        return str(value[:_MAX_TEXT])
    if isinstance(value, int):
        return int(value) if abs(value) < 2**53 else str(value)
    if isinstance(value, float):
        return float(value) if math.isfinite(value) else str(value)
    if isinstance(value, (bytes, bytearray, memoryview)):
        return f"[{len(value)} bytes]"
    if isinstance(value, BaseException):
        return _describe(value)
    if id(value) in parents:
        return "[circular]"
    if len(parents) > 50:
        return "[nested too deeply]"
    inside = (*parents, id(value))
    try:
        if isinstance(value, dict):
            result = {}
            for key, item in value.items():
                key = str(key)
                room[0] -= len(key) + 4
                result[key] = _plain(item, inside, room)
                if room[0] <= 0:
                    break
            return result
        if isinstance(value, (list, tuple, set, frozenset, deque)):
            result = []
            for item in value:
                result.append(_plain(item, inside, room))
                if room[0] <= 0:
                    break
            return result
        if dataclasses.is_dataclass(value) and not isinstance(value, type):
            return {f.name: _plain(getattr(value, f.name, None), inside, room) for f in dataclasses.fields(value)}
        if not isinstance(value, type):
            for method in ("model_dump", "isoformat"):  # Pydantic models, dates and times
                if callable(getattr(value, method, None)):
                    return _plain(getattr(value, method)(), inside, room)
        return repr(value)[:_MAX_TEXT]
    except Exception:
        return "[could not be recorded]"


class _Sender:
    """Sends items from one background thread, so the agent never waits."""

    MAX_ITEMS = 1000
    MAX_QUEUE_BYTES = 50_000_000
    MAX_BATCH_BYTES = 10_000_000
    BATCH_ITEMS = 50

    def __init__(self):
        self.changed = threading.Condition()
        self.queue = deque()
        self.queued_bytes = 0
        self.first_at = 0.0
        self.retry_at = 0.0
        self.urgent = False  # send without waiting for more items
        self.forced = False  # send even while waiting to retry
        self.busy = False
        self.failures = 0
        self.warned = False
        self.thread = None

    def add(self, kind, item, urgent=False):
        try:
            # Not escaped: an emoji would take 12 bytes instead of 4. Half characters become "?".
            data = json.dumps(item, ensure_ascii=False, allow_nan=False).encode("utf-8", "replace")
        except Exception as error:
            return self.warn(f"a step was not recorded ({_describe(error)}).")
        with self.changed:
            if not self.queue:
                self.first_at = time.monotonic()
            self.queue.append((kind, data))
            self.queued_bytes += len(data)
            self.trim()
            self.urgent = self.urgent or urgent
            if self.thread is None:
                self.thread = threading.Thread(target=self.loop, name="backstep", daemon=True)
                try:
                    self.thread.start()
                except RuntimeError:  # Python is closing
                    self.thread = None
            self.changed.notify_all()

    def trim(self):
        while len(self.queue) > self.MAX_ITEMS or (self.queued_bytes > self.MAX_QUEUE_BYTES and len(self.queue) > 1):
            self.queued_bytes -= len(self.queue.popleft()[1])

    def wait_time(self):
        """Seconds until the next request, or None when there is nothing to send."""
        if not self.queue:
            return None
        if self.forced:
            return 0
        now = time.monotonic()
        ready = now if self.urgent or len(self.queue) >= self.BATCH_ITEMS else self.first_at + 0.5
        return max(0, ready - now, self.retry_at - now)

    def loop(self):
        while True:
            with self.changed:
                while (wait := self.wait_time()) != 0:
                    self.changed.wait(wait)
                batch, size = [], 0
                while self.queue and len(batch) < self.BATCH_ITEMS and (not batch or size + len(self.queue[0][1]) <= self.MAX_BATCH_BYTES):
                    batch.append(self.queue.popleft())
                    size += len(batch[-1][1])
                self.queued_bytes -= size
                self.busy = True
            try:
                sent = self.post(batch)
            except Exception as error:  # never lose the thread
                self.warn(f"some steps were not recorded ({_describe(error)}).")
                sent = True
            with self.changed:
                self.busy = False
                if not sent:
                    self.queue.extendleft(reversed(batch))
                    self.queued_bytes += size
                    self.trim()
                    self.failures += 1
                    self.retry_at = time.monotonic() + 5
                    self.forced = False
                elif not self.queue:
                    self.urgent = self.forced = False
                self.changed.notify_all()

    def post(self, batch):
        """Returns False only when trying again later could work."""
        url = (_settings["url"] or os.environ.get("BACKSTEP_URL") or "http://127.0.0.1:4747").rstrip("/")
        key = _settings["key"] or os.environ.get("BACKSTEP_KEY")
        if not key:
            self.warn("BACKSTEP_KEY is not set, so nothing is recorded.")
            return True
        runs, steps = (b",".join(data for kind, data in batch if kind == wanted) for wanted in ("runs", "steps"))
        request = urllib.request.Request(
            url + "/api/ingest", method="POST", data=b'{"runs":[' + runs + b'],"steps":[' + steps + b"]}",
            headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"})
        try:
            # Backstep is on this computer, so ignore any proxy settings.
            with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=2) as reply:
                rejected = json.load(reply).get("rejected")
            if rejected:
                self.warn(f"some steps were not recorded ({rejected[0]['reason']}).")
            return True
        except urllib.error.HTTPError as error:
            with error:
                if error.code >= 500:
                    return False
                try:
                    reason = json.load(error)["error"]
                except (ValueError, KeyError, TypeError):
                    reason = error.code
            self.warn(f"some steps were not recorded ({reason}).")
            return True
        except OSError:
            self.warn(f"could not reach {url}. Steps are kept for a while and sent when it is back.")
            return False

    def warn(self, message):
        if self.warned:
            return
        self.warned = True
        try:
            print(f"Backstep: {message} Your agent is not affected.", file=sys.stderr)
        except Exception:
            pass

    def retry_now(self):
        with self.changed:
            self.retry_at = 0.0
            self.changed.notify_all()

    def flush(self, timeout):
        with self.changed:
            if self.thread is None or not (self.queue or self.busy):
                return
            failures = self.failures
            self.forced = True
            self.changed.notify_all()
            self.changed.wait_for(lambda: not (self.queue or self.busy) or self.failures != failures, timeout)


_sender = _Sender()


def flush(timeout=2.0):
    """Waits until everything recorded so far is sent, or the time is up."""
    _sender.flush(timeout)


def _after_fork():
    global _sender
    _sender = _Sender()  # threads and locks do not survive a fork


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_after_fork)
atexit.register(flush)
