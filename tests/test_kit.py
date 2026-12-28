import asyncio
import contextlib
import functools
import io
import json
import os
import random
import re
import socket
import sqlite3
import subprocess
import sys
import tempfile
import textwrap
import threading
import time
import unittest
import urllib.request
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "kits" / "python"))
import backstep  # noqa: E402
from backstep import flush, step, trace  # noqa: E402


class Server:
    def __init__(self, data, port=0):
        env = {**os.environ, "BACKSTEP_DATA": data, "BACKSTEP_PORT": str(port)}
        command = ["node", "--disable-warning=ExperimentalWarning", "server/main.ts"]
        self.process = subprocess.Popen(command, cwd=ROOT, env=env, stdout=subprocess.PIPE, encoding="utf-8")
        text = ""
        while "Ctrl+C" not in text:
            line = self.process.stdout.readline()
            if not line:
                raise RuntimeError("Backstep did not start: " + text)
            text += line
        self.url = re.search(r"BACKSTEP_URL=(\S+)", text)[1]
        self.key = re.search(r"BACKSTEP_KEY=(\S+)", text)[1]

    def stop(self):
        self.process.kill()
        self.process.wait()
        self.process.stdout.close()


class KitTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.folder = tempfile.TemporaryDirectory(prefix="backstep kit ", ignore_cleanup_errors=True)
        cls.server = Server(cls.folder.name)
        backstep.configure(url=cls.server.url, key=cls.server.key, agent="shop", version="1.2")

    @classmethod
    def tearDownClass(cls):
        cls.server.stop()
        cls.folder.cleanup()

    def runs(self, name, url=None):
        """Every recorded run with this name, oldest first."""
        flush()
        with contextlib.closing(sqlite3.connect(Path(self.folder.name) / "backstep.db")) as db:
            ids = [row[0] for row in db.execute("select id from runs where name = ? order by start_us", [name])]
        return [json.load(urllib.request.urlopen(f"{url or self.server.url}/api/runs/{i}")) for i in ids]

    def test_the_example_in_the_design(self):
        search, reply = str.upper, str.lower

        @trace(agent="my-agent", version="1.2")
        def answer(question):
            with step("search", type="tool", input=question) as s:
                s.output = search(question)
            return reply(s.output)

        self.assertEqual(answer("Hi"), "hi")
        [found] = self.runs("answer")
        run, [root] = found["run"], found["tree"]
        self.assertEqual([run["agent"], run["version"], run["status"], run["input"], run["output"]], ["my-agent", "1.2", "ok", "Hi", "hi"])
        [child] = root["children"]
        self.assertEqual([root["name"], root["type"], child["name"], child["type"], child["input"], child["output"]],
                         ["answer", "agent", "search", "tool", "Hi", "HI"])

    def test_step_details(self):
        @trace(name="details", conversation_id="c1", tags=["t"])
        def work(a, b=2):
            with step("write", type="model", model="m", provider="ollama") as s:
                with step("inner"):
                    pass
                s.tokens_in, s.tokens_out = 10, 5
                s.set("temperature", 0)

        work(1)
        [found] = self.runs("details")
        run, write = found["run"], found["tree"][0]["children"][0]
        self.assertEqual([run["input"], run["conversation_id"], run["tags"], run["agent"], run["cost"]], [{"a": 1, "b": 2}, "c1", ["t"], "shop", 0])
        self.assertEqual([write["tokens_in"], write["tokens_out"], write["attributes"]], [10, 5, {"temperature": 0}])
        self.assertEqual(write["children"][0]["name"], "inner")

    def test_an_error_is_recorded_and_raised_unchanged(self):
        problem = KeyError("stock")

        @trace(name="fails")
        def work():
            with step("buy"):
                raise problem

        with self.assertRaises(KeyError) as caught:
            work()
        self.assertIs(caught.exception, problem)
        [found] = self.runs("fails")
        for item in (found["run"], found["tree"][0], found["tree"][0]["children"][0]):
            self.assertEqual([item["status"], item["error"]], ["error", "KeyError: 'stock'"])

    def check_many(self, name):
        found = self.runs(name)
        self.assertEqual(len(found), 20)
        for item in found:
            n = item["run"]["input"]
            names = [(c["name"], [i["name"] for i in c["children"]]) for c in item["tree"][0]["children"]]
            self.assertEqual(names, [(f"{p}{n}", [f"{p}{n}-inner"]) for p in "abc"])

    def test_20_threads_never_mix(self):
        @trace(name="threads")
        def work(n):
            for part in "abc":
                with step(f"{part}{n}"):
                    time.sleep(random.random() / 50)
                    with step(f"{part}{n}-inner"):
                        time.sleep(random.random() / 200)

        threads = [threading.Thread(target=work, args=[n]) for n in range(20)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.check_many("threads")

    def test_20_async_runs_never_mix(self):
        @trace(name="tasks")
        async def work(n):
            for part in "abc":
                async with step(f"{part}{n}"):
                    await asyncio.sleep(random.random() / 50)
                    with step(f"{part}{n}-inner"):
                        await asyncio.sleep(random.random() / 200)

        async def main():
            await asyncio.gather(*(work(n) for n in range(20)))

        asyncio.run(main())
        self.check_many("tasks")

    def test_generators_still_arrive_one_by_one(self):
        made = []

        @trace(name="stream")
        def words(n):
            with step("think"):
                for i in range(n):
                    made.append(i)
                    yield i

        stream = words(3)
        self.assertEqual(next(stream), 0)
        self.assertEqual(made, [0])
        with step("not part of the run"):
            pass
        self.assertEqual(list(stream), [1, 2])
        [found] = self.runs("stream")
        self.assertEqual([found["run"]["output"], found["run"]["status"]], [[0, 1, 2], "ok"])
        self.assertEqual([c["name"] for c in found["tree"][0]["children"]], ["think"])

        for item in words(3):
            break
        del item
        stream = words(3)
        next(stream)
        stream.close()
        self.assertIsNone(backstep._active.get())
        self.assertEqual(self.runs("stream")[-1]["run"]["output"], [0])

    def test_async_generators(self):
        @trace(name="async stream")
        async def words():
            for i in range(3):
                async with step(f"part {i}"):
                    yield i

        async def main():
            return [i async for i in words()]

        self.assertEqual(asyncio.run(main()), [0, 1, 2])
        [found] = self.runs("async stream")
        self.assertEqual(found["run"]["output"], [0, 1, 2])
        self.assertEqual([c["name"] for c in found["tree"][0]["children"]], ["part 0", "part 1", "part 2"])

    def test_a_traced_function_inside_another(self):
        @trace(name="helper")
        def inner():
            return 1

        @trace(name="outer")
        def outer():
            return inner()

        outer()
        self.assertEqual(self.runs("helper"), [])
        self.assertEqual(self.runs("outer")[0]["tree"][0]["children"][0]["name"], "helper")

    def test_unusual_values_do_not_break_the_agent(self):
        @dataclass
        class Order:
            id: int

        class Hostile:
            def __repr__(self):
                raise RuntimeError("no")

        loop = {"big": 2**70, "nan": float("nan"), "when": datetime(2026, 1, 2), "set": {1}, "bytes": b"abc", "order": Order(7),
                "error": ValueError("bad"), "hostile": Hostile(), 5: "number key", "half": "\ud83d"}
        loop["self"] = loop

        @trace(name="odd")
        def work(value):
            return None

        work(loop)
        got = self.runs("odd")[0]["run"]["input"]
        self.assertEqual({k: v for k, v in got.items() if k != "half"}, {
            "big": str(2**70), "nan": "nan", "when": "2026-01-02T00:00:00", "set": [1], "bytes": "[3 bytes]", "order": {"id": 7},
            "error": "ValueError: bad", "hostile": "[could not be recorded]", "5": "number key", "self": "[circular]"})

    def test_later_changes_do_not_alter_what_was_recorded(self):
        @trace(name="snapshot")
        def work(items):
            items.append(2)

        work([1])
        self.assertEqual(self.runs("snapshot")[0]["run"]["input"], [1])

    def test_very_long_text_is_cut_and_marked(self):
        @trace(name="long")
        def work():
            return "😀" * 1_200_000

        work()
        root = self.runs("long")[0]["tree"][0]
        self.assertTrue(root["truncated"])
        self.assertEqual(set(root["output"]), {"😀"})

    def test_step_outside_trace_just_runs(self):
        with step("alone") as s:
            s.output = 1
            s.set("a", 1)

    def test_the_agent_works_while_backstep_is_off(self):
        with socket.socket() as free:
            free.bind(("127.0.0.1", 0))
            port = free.getsockname()[1]

        @trace(name="offline")
        def work():
            with step("inside"):
                return "fine"

        flush()
        backstep.configure(url=f"http://127.0.0.1:{port}")
        messages = io.StringIO()
        try:
            with contextlib.redirect_stderr(messages):
                started = time.perf_counter()
                self.assertEqual(work(), "fine")
                self.assertLess(time.perf_counter() - started, 0.05)
                flush(5)
                work()
                flush(5)
            self.assertEqual(messages.getvalue().count("Backstep:"), 1)
        finally:
            backstep.configure(url=self.server.url)
        found = self.runs("offline")
        self.assertEqual([[f["run"]["status"], f["run"]["step_count"]] for f in found], [["ok", 2], ["ok", 2]])

    def names(self, nodes):
        return [[n["name"], self.names(n["children"])] if n["children"] else n["name"] for n in nodes]

    def test_a_stream_closed_after_its_run_never_captures_the_next_run(self):
        def stream():
            with step("model", type="model"):
                yield 1
                yield 2

        opened = []

        @trace(name="stream-fails")
        def fails():
            opened.append(stream())
            next(opened[0])
            raise ValueError("stop")

        @trace(name="stream-returned")
        def returns():
            opened.append(stream())
            next(opened[-1])
            return "started"

        @trace(name="stream-next")
        def later():
            with step("own"):
                pass
            opened[-1].close()  # an old stream ends while another run works
            with step("after"):
                pass

        with self.assertRaises(ValueError):
            fails()
        later()
        returns()
        later()
        returns()
        opened[-1].close()  # or between two runs
        later()
        found = self.runs("stream-next")
        self.assertEqual([self.names(r["tree"]) for r in found], [[["stream-next", ["own", "after"]]]] * 3)
        self.assertEqual(self.runs("stream-fails")[0]["run"]["status"], "error")

    def test_two_streams_at_once_do_not_become_parents_of_later_steps(self):
        def stream(name):
            with step(name, type="model"):
                yield 1
                yield 2

        @trace(name="two-streams")
        def work():
            a, b = stream("a"), stream("b")
            next(a), next(b)
            list(a), list(b)
            with step("after"):
                pass

        work()
        [root] = self.runs("two-streams")[0]["tree"]
        self.assertIn("after", [c["name"] for c in root["children"]])

    def test_errors_thrown_into_a_generator_reach_it(self):
        seen = []

        @contextlib.contextmanager
        @trace(name="manager")
        def manager():
            try:
                yield "value"
            except KeyError as error:
                seen.append(error.args[0])

        with manager() as value:
            self.assertEqual(value, "value")
            raise KeyError("undo")

        @contextlib.asynccontextmanager
        @trace(name="manager-async")
        async def manager_async():
            try:
                yield 1
            except KeyError as error:
                seen.append(error.args[0])

        async def use():
            async with manager_async():
                raise KeyError("undo async")

        asyncio.run(use())
        self.assertEqual(seen, ["undo", "undo async"])
        self.assertEqual([self.runs(n)[0]["run"]["status"] for n in ("manager", "manager-async")], ["ok", "ok"])

    def test_long_emoji_text_still_arrives(self):
        @trace(name="emoji")
        def work(text):
            return text

        work("\U0001f600" * 1_000_000)
        run = self.runs("emoji")[0]["run"]
        self.assertEqual([run["status"], run["step_count"]], ["ok", 1])
        self.assertEqual(set(run["output"]), {"\U0001f600"})

    def test_unusual_details_do_not_lose_the_run(self):
        @trace(name="odd-details", version=1.2, conversation_id=7, tags=["a", 5])
        def work():
            with step("chat", type="model", model=3) as s:
                s.tokens_in, s.tokens_out, s.cost = float("nan"), 5.0, float("inf")
            return "broken \ud800 text"

        self.assertEqual(work(), "broken \ud800 text")
        found = self.runs("odd-details")[0]
        self.assertEqual([found["run"][k] for k in ("version", "conversation_id", "tags", "status", "step_count")], ["1.2", "7", ["a", "5"], "ok", 2])
        self.assertEqual(found["tree"][0]["children"][0]["tokens_out"], 5)

    def test_a_partial_function_can_be_traced(self):
        self.assertEqual(trace(agent="shop")(functools.partial(pow, 2))(5), 32)
        self.assertEqual(len(self.runs("pow")), 1)

    def test_linked_objects_are_recorded_quickly(self):
        people = [{"id": n} for n in range(9)]
        for person in people:
            person["friends"] = [p for p in people if p is not person]
        started = time.monotonic()
        trace(name="linked")(lambda x: None)(people)
        self.assertLess(time.monotonic() - started, 2)
        self.assertEqual(self.runs("linked")[0]["run"]["status"], "ok")

    def test_steps_of_a_working_run_are_already_nested(self):
        inside = threading.Event()
        go_on = threading.Event()

        @trace(name="nested-live")
        def work():
            with step("outer"):
                with step("inner"):
                    pass
                inside.set()
                go_on.wait(10)

        thread = threading.Thread(target=work)
        thread.start()
        try:
            inside.wait(10)
            found = self.runs("nested-live")[0]
            self.assertEqual(found["run"]["status"], "running")
            self.assertEqual(self.names(found["tree"]), [["nested-live", [["outer", ["inner"]]]]])
        finally:
            go_on.set()
            thread.join()
        self.assertEqual(self.runs("nested-live")[0]["run"]["step_count"], 3)

    def script(self, name, ending):
        code = textwrap.dedent(f"""
            import sys
            sys.path.insert(0, {str(ROOT / 'kits' / 'python')!r})
            from backstep import trace, step
            @trace(name={name!r})
            def work():
                with step("one"):
                    {ending}
            work()
        """)
        env = {**os.environ, "BACKSTEP_URL": self.server.url, "BACKSTEP_KEY": self.server.key}
        return subprocess.run([sys.executable, "-c", code], env=env, capture_output=True, text=True, timeout=30)

    def test_a_short_script_still_delivers(self):
        self.assertEqual(self.script("short", "pass").returncode, 0)
        [found] = self.runs("short")
        self.assertEqual([found["run"]["status"], found["run"]["step_count"]], ["ok", 2])

    def test_a_crashing_script_still_delivers(self):
        self.assertEqual(self.script("crash", "raise ValueError('boom')").returncode, 1)
        self.assertEqual(self.runs("crash")[0]["run"]["error"], "ValueError: boom")


if __name__ == "__main__":
    unittest.main()
