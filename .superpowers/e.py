def edit(p, pairs):
    s=open(p,encoding='utf8').read()
    for a,b in pairs:
        assert s.count(a)==1,(p,a,s.count(a)); s=s.replace(a,b)
    open(p,'w',encoding='utf8',newline='\n').write(s)
edit('kits/python/clearun.py',[
("Works with normal, async","""To let Clearun test your agent, end your program with: serve(answer)
It answers test questions, both when Clearun starts your program and when it stays running. Use mode() to avoid real
actions, such as sending emails, during a test.

Works with normal, async"""),
("import functools\nimport inspect","import functools\nimport hmac\nimport inspect"),
('__all__ = ["configure", "trace", "step", "flush"]','__all__ = ["configure", "trace", "step", "flush", "run_as", "mode", "serve"]'),
("def _current():","""_call = contextvars.ContextVar("clearun_call", default=None)  # the test that Clearun asked for
_MODES = ("live", "test", "attack")


def _first_call():
    \"\"\"A program that Clearun starts for one question is told about it in its environment.\"\"\"
    kind = os.environ.get("CLEARUN_MODE")
    return {"id": os.environ.get("CLEARUN_RUN_ID"), "mode": kind if kind in _MODES else "live", "version": os.environ.get("CLEARUN_VERSION")}


_program_call = _first_call()


class run_as:
    \"\"\"Gives the next traced run this id, so Clearun can find it: with run_as(run_id): answer(question)\"\"\"

    def __init__(self, run_id, mode="test", version=None):
        self._data = {"id": _text(run_id), "mode": mode if mode in _MODES else "test", "version": _text(version)}

    def __enter__(self):
        self._before = _call.set(self._data)

    def __exit__(self, *_details):
        _call.reset(self._before)


def mode():
    \"\"\"Why the agent is running: "live", "test" or "attack".\"\"\"
    return (_call.get() or _program_call)["mode"]


def _current():"""),
("""            run = {
                "id": str(uuid.uuid4()), "name": label,""","""            call = _call.get() or _program_call
            given, call["id"] = call["id"], None  # only for the first run
            run = {
                "id": given or str(uuid.uuid4()), "source": call["mode"], "name": label,"""),
('"version": _text(version or _settings["version"]), "conv','"version": call["version"] or _text(version or _settings["version"]), "conv'),
("def _after_fork():","""def serve(function, port=4750):
    \"\"\"Answers test questions from Clearun with your function. This computer only, and only with the Clearun key.\"\"\"
    try:
        names = [p for p in inspect.signature(function).parameters.values() if p.kind in (p.POSITIONAL_OR_KEYWORD, p.KEYWORD_ONLY)]
    except (TypeError, ValueError):
        names = []

    def answer(call):
        value = call.get("input")
        with run_as(call.get("run_id"), call.get("mode"), call.get("version")):
            result = function(**value) if len(names) > 1 and isinstance(value, dict) else function(value)
            if inspect.isawaitable(result):
                async def wait():
                    return await result
                result = asyncio.run(wait())
            elif inspect.isasyncgen(result):
                async def collect():
                    return [item async for item in result]
                result = asyncio.run(collect())
            elif inspect.isgenerator(result):
                result = list(result)
            if isinstance(result, list) and result and all(isinstance(item, str) for item in result) and names is not None and _streams(function):
                result = "".join(result)
        flush()
        return json.dumps({"output": _snapshot(result)}, ensure_ascii=False).encode("utf-8", "replace")

    if os.environ.get("CLEARUN_RUN_ID"):  # Clearun started this program for one question
        reply = answer(json.loads(sys.stdin.buffer.read()))
        sys.stdout.flush()
        sys.stdout.buffer.write(b"\\n" + reply + b"\\n")
        sys.stdout.flush()
        return

    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    class Handler(BaseHTTPRequestHandler):
        def reply(self, status, body):
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def refuse(self, status, reason):
            self.close_connection = True
            self.reply(status, json.dumps({"error": reason}).encode())

        def do_GET(self):
            self.refuse(405, "This address answers test questions from Clearun.")

        def do_POST(self):
            size = int(self.headers.get("Content-Length") or 0) if (self.headers.get("Content-Length") or "0").isdigit() else 0
            if size > 20_000_000:
                return self.refuse(413, "The question is too large.")
            body = self.rfile.read(size)
            host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
            key = _settings["key"] or os.environ.get("CLEARUN_KEY") or ""
            if host not in ("127.0.0.1", "localhost") or self.headers.get("Origin"):
                return self.refuse(403, "Only Clearun on this computer can use this address.")
            if not key or not hmac.compare_digest((self.headers.get("Authorization") or "").encode(), f"Bearer {key}".encode()):
                return self.refuse(401, "The Clearun key is missing or wrong. Set CLEARUN_KEY for this agent.")
            try:
                call = json.loads(body)
                if not isinstance(call, dict):
                    raise ValueError
            except ValueError:
                return self.refuse(400, "The question is not valid JSON.")
            try:
                self.reply(200, answer(call))
            except Exception as error:
                flush()
                self.refuse(500, _describe(error))

        def log_message(self, *_details):
            pass

    with ThreadingHTTPServer(("127.0.0.1", port), Handler) as server:
        server.daemon_threads = True
        print(f"Ready for tests from Clearun at http://127.0.0.1:{port}", file=sys.stderr)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


def _after_fork():"""),
("import atexit\n","import asyncio\nimport atexit\n"),
])
# simpler stream handling
edit('kits/python/clearun.py',[
("""                async def collect():
                    return [item async for item in result]
                result = asyncio.run(collect())
            elif inspect.isgenerator(result):
                result = list(result)
            if isinstance(result, list) and result and all(isinstance(item, str) for item in result) and names is not None and _streams(function):
                result = "".join(result)
""","""                async def collect():
                    return [item async for item in result]
                result = _join(asyncio.run(collect()))
            elif inspect.isgenerator(result):
                result = _join(list(result))
"""),
("def serve(function, port=4750):","""def _join(items):
    \"\"\"A stream of text is one text.\"\"\"
    return "".join(items) if items and all(isinstance(item, str) for item in items) else items


def serve(function, port=4750):"""),
])
edit('kits/js/clearun.ts',[
(" * Set CLEARUN_KEY (and"," * To let Clearun test your agent, end your program with: await serve(answer)\n * It answers test questions, both when Clearun starts your program and when it stays running. Use mode() to avoid real\n * actions, such as sending emails, during a test.\n *\n * Set CLEARUN_KEY (and"),
("import { randomUUID } from 'node:crypto'\n","import { randomUUID, timingSafeEqual } from 'node:crypto'\nimport { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'\n"),
("export function configure(","""export type Mode = 'live' | 'test' | 'attack'
export interface CallOptions {
  runId?: string | undefined
  mode?: Mode | undefined
  version?: string | undefined
}
const readMode = (value: unknown, other: Mode): Mode => (value === 'live' || value === 'test' || value === 'attack' ? value : other)
/** The test that Clearun asked for. */
const calls = new AsyncLocalStorage<{ id: string | undefined; mode: Mode; version: string | undefined }>()
/** A program that Clearun starts for one question is told about it in its environment. */
const programCall = { id: process.env.CLEARUN_RUN_ID || undefined, mode: readMode(process.env.CLEARUN_MODE, 'live'), version: process.env.CLEARUN_VERSION || undefined }

/** Gives the next traced run inside `fn` this id, so Clearun can find it. */
export function runAs<R>(options: CallOptions, fn: () => R): R {
  return calls.run({ id: text(options.runId), mode: readMode(options.mode, 'test'), version: text(options.version) }, fn)
}

/** Why the agent is running. */
export const mode = (): Mode => (calls.getStore() ?? programCall).mode

export function configure("""),
("""    const run = {
      id: randomUUID(), name, agent: text(options.agent ?? settings.agent) ?? 'my-agent', version: text(options.version ?? settings.version),""","""    const call = calls.getStore() ?? programCall
    const given = call.id
    call.id = undefined // only for the first run
    const run = {
      id: given ?? randomUUID(), source: call.mode, name, agent: text(options.agent ?? settings.agent) ?? 'my-agent', version: call.version ?? text(options.version ?? settings.version),"""),
("let triedAtExit = false","""async function readAll(stream: AsyncIterable<unknown>, max = 20_000_000): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of stream) {
    size += (chunk as Buffer).length
    if (size <= max) chunks.push(chunk as Buffer)
  }
  if (size > max) throw new Error('The question is too large.')
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Answers test questions from Clearun with your function. This computer only, and only with the Clearun key.
 * Returns the web server, or nothing when Clearun started this program for one question.
 */
export async function serve(fn: (input: never) => unknown, { port = 4750 }: { port?: number } = {}): Promise<Server | undefined> {
  const answer = async (call: { input?: unknown; run_id?: string; mode?: Mode; version?: string }) => {
    const output = await runAs({ runId: call.run_id, mode: call.mode, version: call.version }, async () => fn(call.input as never))
    await flush()
    return JSON.stringify({ output: snapshot(output) ?? null })
  }

  if (process.env.CLEARUN_RUN_ID) {
    const reply = await answer(JSON.parse(await readAll(process.stdin)))
    await new Promise((done) => process.stdout.write(`\\n${reply}\\n`, done))
    process.exit(0) // an open connection must not keep the program running
  }

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, body: string) => void res.writeHead(status, { 'content-type': 'application/json' }).end(body)
    const refuse = (status: number, reason: string) => send(status, JSON.stringify({ error: reason }))
    let body: string
    try {
      body = await readAll(req)
    } catch (error) {
      return refuse(413, (error as Error).message)
    }
    if (req.method !== 'POST') return refuse(405, 'This address answers test questions from Clearun.')
    if (!/^(127\\.0\\.0\\.1|localhost)(:\\d+)?$/.test(req.headers.host ?? '') || req.headers.origin) return refuse(403, 'Only Clearun on this computer can use this address.')
    const { key } = target()
    const given = Buffer.from(req.headers.authorization ?? '')
    const wanted = Buffer.from(`Bearer ${key}`)
    if (!key || given.length !== wanted.length || !timingSafeEqual(given, wanted)) return refuse(401, 'The Clearun key is missing or wrong. Set CLEARUN_KEY for this agent.')
    let call: unknown
    try {
      call = JSON.parse(body)
    } catch {
      // Refused below.
    }
    if (typeof call !== 'object' || call === null) return refuse(400, 'The question is not valid JSON.')
    try {
      send(200, await answer(call))
    } catch (error) {
      await flush()
      refuse(500, describe(error))
    }
  }
  const server = createServer((req, res) => void handle(req, res).catch(() => res.destroy()))
  await new Promise<void>((done, fail) => server.once('error', fail).listen(port, '127.0.0.1', done))
  console.error(`Ready for tests from Clearun at http://127.0.0.1:${port}`)
  return server
}

let triedAtExit = false"""),
])
