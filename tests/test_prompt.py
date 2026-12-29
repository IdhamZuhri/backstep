import asyncio
import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock
from urllib.parse import parse_qs, urlparse

KIT = Path(__file__).resolve().parent.parent / "kits" / "python"
sys.path.insert(0, str(KIT))
import clearun  # noqa: E402
from clearun import flush, prompt, run_as, trace  # noqa: E402

KEY = "k" * 43


class FakeClearun:
    """Answers like Clearun. `prompts` holds {name: {version: text}} and `live` {name: version}."""

    def __init__(self):
        self.prompts, self.live, self.asked, self.runs, self.silent = {}, {}, [], {}, False
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def answer(self, status, body):
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                if fake.silent:
                    time.sleep(3)
                    return
                if self.headers.get("Authorization") != "Bearer " + KEY:
                    return self.answer(401, {"error": "The Clearun key is missing or wrong."})
                query = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}
                fake.asked.append(query)
                version = int(query.get("version") or fake.live.get(query["name"], 0))
                text = fake.prompts.get(query["name"], {}).get(version)
                if text is None:
                    return self.answer(404, {"error": f"There is no {query['name']}@{version}."})
                self.answer(200, {"name": query["name"], "version": version, "text": text})

            def do_POST(self):
                for run in json.loads(self.rfile.read(int(self.headers["Content-Length"])))["runs"]:
                    fake.runs[run["name"]] = {**fake.runs.get(run["name"], {}), **run}
                self.answer(200, {"rejected": []})

            def log_message(self, *_details):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.server.block_on_close = False
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()

    def stop(self):
        self.server.shutdown()
        self.server.server_close()


class PromptTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory(prefix="clearun prompt ")
        self.addCleanup(self.folder.cleanup)
        patch = mock.patch.dict(os.environ, {"CLEARUN_CACHE": self.folder.name})
        patch.start()
        self.addCleanup(patch.stop)
        self.fake = FakeClearun()
        self.addCleanup(self.fake.stop)
        self.forget()

    def forget(self):
        """Like a program that has just started."""
        clearun._prompts = clearun._Prompts()
        clearun.configure(url=self.fake.url, key=KEY, agent="shop", version="1")
        self.now = 1000.0
        clearun._prompts.clock = lambda: self.now

    def publish(self, name, version, text):
        self.fake.prompts.setdefault(name, {})[version] = text
        self.fake.live[name] = version

    def recorded(self, name):
        flush()
        return self.fake.runs[name].get("prompt_version")

    def test_the_live_text_is_filled_in_and_recorded(self):
        self.publish("support", 3, 'Anda pembantu {{ shop }}. {"a": {"b": 1}} {{stock}}')

        @trace(name="filled")
        def answer(_question):
            return prompt("support", variables={"shop": "Kedai {{stock}}", "stock": [1, "é"]})

        self.assertEqual(answer("hai"), 'Anda pembantu Kedai {{stock}}. {"a": {"b": 1}} [1,"é"]')
        self.assertEqual(self.recorded("filled"), "support@3")

    def test_every_prompt_of_a_run_is_recorded_once(self):
        self.publish("support", 3, "a")
        self.publish("greeting", 1, "b")

        @trace(name="two")
        def answer():
            for name in ("support", "greeting", "support"):
                prompt(name)

        answer()
        self.assertEqual(self.recorded("two"), "greeting@1, support@3")

        @trace(name="default only")
        def plain():
            return prompt("unknown", default="Hai {{x}}", variables={"x": 5})

        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(plain(), "Hai 5")
        self.assertIsNone(self.recorded("default only"))
        self.assertEqual(prompt("support"), "a", "outside a run")

    def test_the_version_is_known_even_if_the_agent_is_killed(self):
        self.publish("support", 3, "a")

        @trace(name="killed")
        def answer():
            prompt("support")
            flush()
            return self.fake.runs["killed"].copy()

        self.assertEqual([answer()[k] for k in ("status", "prompt_version")], ["running", "support@3"])

    def test_a_new_live_version_arrives_after_5_seconds(self):
        self.publish("support", 1, "lama")
        self.assertEqual([prompt("support"), prompt("support"), len(self.fake.asked)], ["lama", "lama", 1])
        self.publish("support", 2, "baru")
        self.now += 4
        self.assertEqual(prompt("support"), "lama")
        self.now += 2
        self.assertEqual(prompt("support"), "baru")

    def test_the_last_copy_is_used_while_clearun_is_closed(self):
        self.publish("support", 1, "teks ✓")
        prompt("support")
        self.fake.stop()
        self.now += 60
        start = time.monotonic()
        with contextlib.redirect_stderr(io.StringIO()) as warned:
            self.assertEqual({prompt("support", default="other") for _ in range(20)}, {"teks ✓"})
        self.assertLess(time.monotonic() - start, 1.5)
        self.assertEqual(warned.getvalue().count("Clearun:"), 1)

        code = "import sys; from clearun import prompt; sys.stdout.reconfigure(encoding='utf-8'); print(prompt('support'))"
        env = {**os.environ, "PYTHONPATH": str(KIT), "CLEARUN_URL": self.fake.url + "/", "CLEARUN_KEY": KEY}
        other = subprocess.run([sys.executable, "-c", code], env=env, capture_output=True, encoding="utf-8", timeout=20)
        self.assertEqual(other.stdout.strip(), "teks ✓", other.stderr)

    def test_without_a_copy_the_default_is_used(self):
        self.fake.stop()
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(prompt("support", default="asal"), "asal")
            with self.assertRaisesRegex(RuntimeError, "support.*default"):
                prompt("support")

    def test_a_silent_server_does_not_hold_the_agent(self):
        self.fake.silent = True
        start = time.monotonic()
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual([prompt("support", default="asal"), prompt("other", default="b")], ["asal", "b"])
        self.assertLess(time.monotonic() - start, 1.5)

    def test_taken_off_live_it_does_not_come_back_while_clearun_is_closed(self):
        self.publish("gone", 1, "lama")
        prompt("gone")
        del self.fake.live["gone"]
        self.forget()
        prompt("gone", default="asal")
        self.fake.stop()
        self.forget()
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual([prompt("gone"), prompt("gone", default="asal")], ["lama", "asal"])

    def test_localhost_does_not_cost_a_second(self):
        self.publish("fast", 1, "a")
        clearun.configure(url=self.fake.url.replace("127.0.0.1", "localhost"), key=KEY)
        start = time.perf_counter()
        self.assertEqual(prompt("fast"), "a")
        self.assertLess(time.perf_counter() - start, 0.5)

    def test_not_found_from_another_program_does_not_remove_the_copy(self):
        self.publish("mine", 1, "lama")
        prompt("mine")
        self.now += 6
        page = urllib.error.HTTPError("u", 404, "Not Found", {}, io.BytesIO(b"<h1>Not found</h1>"))
        with mock.patch("urllib.request.OpenerDirector.open", side_effect=page), contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(prompt("mine", default="asal"), "lama")

    def test_taken_off_live_the_default_wins_over_the_copy(self):
        self.publish("support", 1, "lama")
        prompt("support")
        self.fake.live.clear()
        self.now += 6
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual([prompt("support", default="asal"), prompt("support")], ["asal", "lama"])

    def test_a_test_gets_exactly_the_version_it_asked_for(self):
        self.fake.prompts["support"] = {3: "tiga", 7: "tujuh"}
        self.fake.live["support"] = 3
        self.publish("greeting", 1, "hai")

        @trace(name="asked")
        def answer():
            return prompt("support") + prompt("greeting")

        with run_as("r1", "test", None, "support@7"):
            self.assertEqual(answer(), "tujuhhai")
        self.assertEqual(self.recorded("asked"), "greeting@1, support@7")
        self.assertEqual(prompt("support"), "tiga")
        with run_as("r2", "test", None, "support@9"), self.assertRaisesRegex(RuntimeError, "support@9"):
            prompt("support", default="asal")
        self.fake.stop()
        self.forget()
        with run_as("r3", "test", None, "support@7"), self.assertRaisesRegex(RuntimeError, "support@7"):
            prompt("support", default="asal")
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(prompt("support"), "tiga", "the copy is of the live version")

    def test_a_missing_value_stays_visible_and_warns_once(self):
        self.publish("support", 1, "{{shop}} {{day}}")
        with contextlib.redirect_stderr(io.StringIO()) as warned:
            self.assertEqual({prompt("support", variables={"day": None}) for _ in range(3)}, {"{{shop}} {{day}}"})
        self.assertRegex(warned.getvalue(), r"^Clearun: .*support.*shop, day.*\n$")

    def test_names_are_checked_and_damaged_copies_ignored(self):
        for name in ("../x", "Support", "", None, "a\n"):
            with self.assertRaises(ValueError):
                prompt(name, default="x")
        self.assertEqual([self.fake.asked, os.listdir(self.folder.name)], [[], []])
        self.publish("support", 1, "satu")
        prompt("support")
        [file] = Path(self.folder.name).iterdir()
        self.fake.stop()
        for damage in ("{", "[]", '{"name":"support","version":"1","text":5}', ""):
            file.write_text(damage, encoding="utf-8")
            self.forget()
            clearun._prompts.pause_until = self.now + 1  # the closed server is tested above
            self.assertEqual(prompt("support", default="asal"), "asal", damage)

    def test_a_folder_that_cannot_be_written_is_no_problem(self):
        blocked = Path(self.folder.name) / "file"
        blocked.write_text("x")
        self.publish("support", 1, "satu")
        with mock.patch.dict(os.environ, {"CLEARUN_CACHE": str(blocked)}):
            self.assertEqual(prompt("support"), "satu")

    def test_many_threads_make_one_request(self):
        self.publish("support", 1, "satu")
        threads = [threading.Thread(target=prompt, args=("support",)) for _ in range(20)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(len(self.fake.asked), 1)

    def test_async_agents(self):
        self.publish("support", 1, "satu")
        self.publish("greeting", 2, "hai")

        @trace(name="async")
        async def answer():
            return prompt("support") + await asyncio.to_thread(prompt, "greeting")

        self.assertEqual(asyncio.run(answer()), "satuhai")
        self.assertEqual(self.recorded("async"), "greeting@2, support@1")


if __name__ == "__main__":
    unittest.main()
