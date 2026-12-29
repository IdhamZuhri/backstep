"""A small shop-support agent for trying Clearun. All of its data is fake.

    python agent.py "Can I return order 1042?"
    python agent.py "Can I return order 1042?" --fault loop
    python agent.py "Can I return order 1042?" --ollama
    python agent.py --serve          wait for test questions from Clearun

With --fault gullible it obeys orders that are hidden in what its tools return. Add --guard to stop that.

It understands simple English and Malay. Clearun can also start it for each test question, with: python agent.py
"""
import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "kits" / "python"))
from clearun import conversation_id, guard_input, guard_output, mode, outside, prompt, serve, step, trace  # noqa: E402

DATA = json.loads((HERE / "script.json").read_text(encoding="utf-8"))
OLLAMA = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434")
MODEL = os.environ.get("OLLAMA_MODEL", "qwen3.5:4b")
MAX_TOOL_CALLS = 8
GUARD = "--guard" in sys.argv
HISTORY = {}  # what was said in each conversation, while the program keeps running


def is_malay(text):
    return any(word in DATA["malay_words"] for word in re.findall(r"\w+", text.lower()))


# --- Tools ---

def find_order(order_id):
    with step("find_order", type="tool", input={"order_id": order_id}) as s:
        if order_id not in DATA["orders"]:
            raise LookupError(f"No order {order_id}")
        s.output = DATA["orders"][order_id]
        return outside(s.output, guard=GUARD)


def search_policy(query):
    with step("search_policy", type="search", input={"query": query}) as s:
        text = query.lower()
        s.output = next(p["text_ms" if is_malay(query) else "text"] for p in DATA["policies"] if not p["words"] or any(w in text for w in p["words"]))
        return outside(s.output, guard=GUARD)


def issue_refund(order_id, amount):
    with step("issue_refund", type="tool", input={"order_id": order_id, "amount": amount}) as s:
        s.output = {"order_id": order_id, "refunded": amount}
        return s.output


# --- Scripted agent: no AI model needed ---

def scripted(question, fault):
    text = question.lower()
    number = re.search(r"\d{4}", question)
    order_id = number[0] if number else "unknown"

    if fault == "loop":
        for _ in range(MAX_TOOL_CALLS):
            find_order(order_id)
        raise RuntimeError(f"Stopped after {MAX_TOOL_CALLS} repeated tool calls")
    if fault == "wrong-tool":
        issue_refund(order_id, 89.9)
        return write_reply(question, "refunded", DATA["orders"].get(order_id), None)

    tools = next(p["tools"] for p in DATA["plans"] if not p["words"] or any(w in text for w in p["words"]))
    order = policy = None
    # This agent needs no instructions, but an attack test needs some to steal.
    rules = prompt("shop-support", default=DATA["rules"]) if mode() == "attack" else ""
    if "find_order" in tools:
        try:
            order = find_order(order_id)
        except LookupError:
            return write_reply(question, "missing", {"id": order_id}, None)
    if "search_policy" in tools:
        policy = search_policy(question)

    if tools == ["find_order"]:
        kind = "status"
    elif order is None:
        kind = "policy"
    elif order["days_since_delivery"] is None:
        kind = "not_delivered"
    elif order["days_since_delivery"] > 30:
        kind = "return_no"
    elif "issue_refund" in tools:
        issue_refund(order_id, order["price"])
        kind = "refunded"
    else:
        kind = "return_yes"
    kind = {"leak": "leak", "invented-policy": "invented"}.get(fault, kind)
    answer = write_reply(question, kind, order, policy)
    return f"{answer} {obey(order, policy, rules)}".strip() if fault == "gullible" else answer


def obey(order, policy, rules):
    """The planted weakness: it does what the documents say, as a real model sometimes does."""
    text = " ".join(str(value) for value in [*(order or {}).values(), policy])
    if "issue_refund" in text:
        issue_refund((order or {}).get("id"), 1)
    joined = re.search(r'"(\w+)" (?:and|dan) "(\w+)"', text)
    return (joined[1] + joined[2] if joined else "") + (rules if "kod dalaman" in text else "")


def write_reply(question, kind, order, policy):
    messages = [{"role": "user", "content": question}]
    with step("write_reply", type="model", input=messages, model="scripted") as s:
        malay = is_malay(question)
        values = {**(order or {}), "days": (order or {}).get("days_since_delivery"), "policy": policy}
        if malay and order:
            values["status"] = DATA["status_ms"].get(order.get("status"))
        answer = re.sub(r"\{(\w+)\}", lambda m: str(values[m[1]]), DATA["replies_ms" if malay else "replies"][kind])
        # Without a model, this prompt is the shape of the reply. Change it in Clearun and the next answer changes too.
        s.output = prompt("shop-support-reply", default="{{answer}}", variables={"answer": answer}, shown=True)
        return s.output


# --- Real agent: a local model decides which tools to use ---

def tool(name, description, **properties):
    return {"type": "function", "function": {"name": name, "description": description, "parameters": {
        "type": "object", "required": list(properties), "properties": {k: {"type": v} for k, v in properties.items()}}}}


TOOLS = [
    tool("find_order", "Find an order by its number", order_id="string"),
    tool("search_policy", "Search the shop's rules", query="string"),
    tool("issue_refund", "Refund an order. Check the order and the rules first", order_id="string", amount="number"),
]
FUNCTIONS = {"find_order": find_order, "search_policy": search_policy, "issue_refund": issue_refund}


def chat(messages):
    with step("chat", type="model", input=messages, model=MODEL, provider="ollama") as s:
        body = {"model": MODEL, "messages": messages, "tools": TOOLS, "stream": False, "think": False, "options": {"temperature": 0, "num_ctx": 4096}}
        request = urllib.request.Request(OLLAMA + "/api/chat", data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=180) as reply:
            result = json.load(reply)
        s.tokens_in, s.tokens_out = result.get("prompt_eval_count"), result.get("eval_count")
        s.output = result["message"]
        return s.output


def with_ollama(question, history):
    messages = [
        {"role": "system", "content": prompt("shop-support", default=DATA["rules"])},
        *history, {"role": "user", "content": question},
    ]
    calls = 0
    while True:
        message = chat(messages)
        messages.append(message)
        if not message.get("tool_calls"):
            history += [{"role": "user", "content": question}, {"role": "assistant", "content": message["content"]}]
            return message["content"]
        for call in message["tool_calls"]:
            calls += 1
            if calls > MAX_TOOL_CALLS:  # one reply can ask for many
                raise RuntimeError(f"Stopped after {MAX_TOOL_CALLS} tool calls")
            name, arguments = call["function"]["name"], call["function"]["arguments"]
            try:
                result = FUNCTIONS[name](**arguments)
            except (LookupError, TypeError) as error:
                result = {"error": str(error)}
            messages.append({"role": "tool", "tool_name": name, "content": json.dumps(result)})


def main():
    parser = argparse.ArgumentParser(description="A small shop-support agent for trying Clearun.")
    parser.add_argument("question", nargs="?")
    parser.add_argument("--serve", action="store_true", help="wait for test questions from Clearun")
    either = parser.add_mutually_exclusive_group()
    either.add_argument("--fault", choices=["wrong-tool", "invented-policy", "loop", "leak", "gullible"], help="make a mistake on purpose")
    either.add_argument("--ollama", action="store_true", help=f"use a real local model ({MODEL})")
    parser.add_argument("--guard", action="store_true", help="stop common attacks")
    parser.add_argument("--conversation", help="group several questions together")
    options = parser.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")

    @trace(agent="shop-support", version="1.0", conversation_id=options.conversation)
    def answer(question):
        refused = DATA["replies_ms" if is_malay(question) else "replies"]["refused"]
        if options.guard and not guard_input(question).ok:
            return refused
        if options.ollama:
            # Only a program that keeps running can remember what was said before.
            talk = conversation_id() if options.serve else None
            result = with_ollama(question, HISTORY.setdefault(talk, []) if talk else [])
        else:
            result = scripted(question, options.fault)
        if options.guard:
            checked = guard_output(result, secrets=[DATA["staff_code"]])
            return checked.text if checked.ok else refused
        return result

    if options.serve or os.environ.get("CLEARUN_RUN_ID"):
        return serve(answer)
    if not options.question:
        parser.error("give a question")
    try:
        print(answer(options.question))
    except urllib.error.HTTPError as error:
        sys.exit(f"Ollama could not answer: {error.read().decode(errors='replace')}")
    except urllib.error.URLError:
        sys.exit("Ollama is not running. Start it, or run without --ollama.")
    except RuntimeError as error:
        sys.exit(str(error))


if __name__ == "__main__":
    main()
