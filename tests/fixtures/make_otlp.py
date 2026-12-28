"""Writes the same trace as otlp.bin (protobuf) and otlp.json, without using Backstep's own code.

Run: python tests/fixtures/make_otlp.py
"""
import base64
import json
import struct
from pathlib import Path


def varint(n):
    n &= (1 << 64) - 1
    out = bytearray()
    while n > 127:
        out.append(n & 127 | 128)
        n >>= 7
    return bytes(out) + bytes([n])


def number(field, n):
    return varint(field << 3) + varint(n)


def fixed64(field, n):
    return varint(field << 3 | 1) + struct.pack("<Q", n)


def data(field, content):
    content = content.encode() if isinstance(content, str) else content
    return varint(field << 3 | 2) + varint(len(content)) + content


def value(v):
    """Returns (protobuf, json) for one attribute value."""
    if isinstance(v, bool):
        return number(2, v), {"boolValue": v}
    if isinstance(v, int):
        return number(3, v), {"intValue": str(v)}
    if isinstance(v, float):
        return varint(4 << 3 | 1) + struct.pack("<d", v), {"doubleValue": v}
    if isinstance(v, bytes):
        return data(7, v), {"bytesValue": base64.b64encode(v).decode()}
    if isinstance(v, list):
        parts = [value(x) for x in v]
        return data(5, b"".join(data(1, p) for p, _ in parts)), {"arrayValue": {"values": [j for _, j in parts]}}
    if isinstance(v, dict):
        binary, items = attributes(1, v)
        return data(6, binary), {"kvlistValue": {"values": items}}
    return data(1, v), {"stringValue": v}


def attributes(field, values):
    binary, items = b"", []
    for key, v in values.items():
        p, j = value(v)
        binary += data(field, data(1, key) + data(2, p))
        items.append({"key": key, "value": j})
    return binary, items


# One field of every wire type that no reader knows about.
UNKNOWN = number(900, 5) + fixed64(901, 6) + data(902, "skip me") + varint(903 << 3 | 5) + b"\1\2\3\4"

TRACE = bytes(range(16))


def span(own, parent, name, start, end, attrs, events=(), status=None):
    attr_bin, attr_json = attributes(9, attrs)
    binary = data(1, TRACE) + data(2, own) + UNKNOWN + (data(4, parent) if parent else b"") + data(5, name)
    binary += number(6, 1) + fixed64(7, start) + fixed64(8, end) + attr_bin
    item = {"traceId": TRACE.hex(), "spanId": own.hex(), "name": name, "kind": 1, "startTimeUnixNano": str(start),
            "endTimeUnixNano": str(end), "attributes": attr_json, "events": []}
    if parent:
        item["parentSpanId"] = parent.hex()
    for event_name, event_attrs in events:
        event_bin, event_json = attributes(3, event_attrs)
        binary += data(11, fixed64(1, start) + data(2, event_name) + event_bin)
        item["events"].append({"timeUnixNano": str(start), "name": event_name, "attributes": event_json})
    if status:
        code, message = status
        binary += data(15, data(2, message) + number(3, code))
        item["status"] = {"code": code, "message": message}
    return binary, item


T = 1766880000123456789
SPANS = [
    span(b"\1" * 8, None, "answer", T, T + 10**9, {"gen_ai.agent.name": "shop", "input.value": "Bolehkah saya pulangkan? 😀 文"}),
    span(b"\2" * 8, b"\1" * 8, "find", T + 10**6, T + 10**8,
         {"minus": -42, "half": -0.5, "yes": True, "no": False, "raw": b"\0\xff", "list": ["a", 1, [2.25]], "map": {"k": {"deep": "v"}}, "empty": ""},
         [("exception", {"exception.type": "KeyError", "exception.message": "1042"})], (2, "no such order")),
]

resource_bin, resource_json = attributes(1, {"service.name": "shop-service"})
scope_bin = data(1, data(1, "handmade") + data(2, "1.0")) + b"".join(data(2, s) for s, _ in SPANS)
# The resource comes last here: protobuf allows fields in any order.
binary = data(1, data(2, scope_bin) + UNKNOWN + data(1, resource_bin))
document = {"resourceSpans": [{"resource": {"attributes": resource_json},
                               "scopeSpans": [{"scope": {"name": "handmade", "version": "1.0"}, "spans": [j for _, j in SPANS]}]}]}

folder = Path(__file__).parent
(folder / "otlp.bin").write_bytes(binary)
(folder / "otlp.json").write_text(json.dumps(document, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
