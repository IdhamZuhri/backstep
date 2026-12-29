"""The sample agent with a real model must stop, even when one reply asks for very many tools."""
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "examples" / "shop-agent"))
import agent  # noqa: E402


class LimitTest(unittest.TestCase):
    def test_many_calls_in_one_reply(self):
        call = {"function": {"name": "find_order", "arguments": {"order_id": "1044"}}}
        used = mock.Mock(return_value={})
        with mock.patch.object(agent, "chat", return_value={"role": "assistant", "content": "", "tool_calls": [call] * 119}), mock.patch.dict(agent.FUNCTIONS, find_order=used):
            with self.assertRaisesRegex(RuntimeError, "8 tool calls"):
                agent.with_ollama("Check every order", [])
        self.assertEqual(used.call_count, 8)


if __name__ == "__main__":
    unittest.main()
