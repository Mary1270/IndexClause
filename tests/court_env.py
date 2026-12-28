"""Loads the court on the offline SDK stand-in, with recorded Eurostat values. Shared by unit and end-to-end tests."""
import importlib.util
import json
import os
import pathlib
import sys
from urllib.parse import parse_qs, urlparse

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tests" / "stub"))
import genlayer as gl  # noqa: E402
from genlayer.types import Address  # noqa: E402

COURT_FILE = pathlib.Path(os.environ.get("COURT_FILE", ROOT / "contracts" / "indexclause_court.py"))
spec = importlib.util.spec_from_file_location("indexclause_court", COURT_FILE)
court_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(court_module)

RECORDED = json.loads((ROOT / "data" / "eurostat-recorded.json").read_text())
NOTICE = "<p>HICP monthly data.</p><p>Please note that this dataset is discontinued and replaced by dataset <a href='https://ec.europa.eu/x/prc_hicp_minr'>prc_hicp_minr</a></p>"
NOTICE_QUOTE = "Please note that this dataset is discontinued and replaced by dataset prc_hicp_minr"
RPC = "https://rpc.testnet.arc.io"
SEAT = "0x" + "5e" * 20
OUTBOX = "0x" + "0b" * 20


class Eurostat:
    """Answers like the dissemination API: JSON-stat 2.0, one series per request."""

    def __init__(self):
        self.series = {k: dict(v["values"]) for k, v in RECORDED["series"].items()}
        self.labels = {k: (v["item_label"], v["unit_label"]) for k, v in RECORDED["series"].items()}
        first = RECORDED["first_released"]
        self.final = {k: dict(v["final"]) for k, v in first.items()}
        self.flash = {k: dict(v["flash"]) for k, v in first.items()}
        self.flags = {}
        self.notices = {"prc_hicp_midx": NOTICE, "prc_hicp_minr": "<p>Monthly HICP indices.</p>", "prc_hicp_fpd": "First released data."}
        self.status = 200
        self.change = None

    def answer(self, url):
        if self.status != 200:
            return gl.Response(self.status, b"<html>maintenance</html>")
        parsed = urlparse(url)
        query = {k: v[0] for k, v in parse_qs(parsed.query).items()}
        dataset = parsed.path.rsplit("/", 1)[1]
        item_dim = "coicop" if dataset == "prc_hicp_midx" else "coicop18"
        item, unit, geo = query.get(item_dim), query["unit"], query["geo"]
        name = "prc_hicp_minr" if dataset == "prc_hicp_fpd" else dataset
        key = "/".join((name, unit, str(item), geo))
        pool = self.final if dataset == "prc_hicp_fpd" else self.series
        if key not in pool:
            return gl.Response(400, b'{"error":[{"status":400,"id":100,"label":"No results found"}]}')
        values = {m: v for m, v in pool[key].items() if m >= query["sinceTimePeriod"]}
        months = sorted(values)
        dims = {"freq": {"M": "Monthly"}, "unit": {unit: self.labels[key][1]}, item_dim: {item: self.labels[key][0]}}
        if dataset == "prc_hicp_fpd":
            dims["release"] = {query["release"]: "Final"} if "release" in query else {"FIN": "Final", "FLS": "Flash"}
        dims["geo"] = {geo: "Germany"}
        dims["time"] = {m: m for m in months}
        marks = self.flags.get(key, {})
        body = {
            "version": "2.0", "class": "dataset", "label": "HICP - " + dataset, "source": "ESTAT",
            "updated": "2026-12-17T11:00:00+0100",
            "value": {str(i): float(values[m]) for i, m in enumerate(months)},
            "id": list(dims), "size": [len(d) for d in dims.values()],
            "dimension": {k: {"label": k, "category": {"index": {c: i for i, c in enumerate(d)}, "label": d}} for k, d in dims.items()},
            "extension": {"id": dataset.upper(), "description": self.notices[dataset]},
        }
        if marks:
            body["status"] = {str(i): marks[m] for i, m in enumerate(months) if m in marks}
        if self.change:
            self.change(body)
        return gl.Response(200, json.dumps(body).encode())


def month(text):
    return int(text[:4]) * 12 + int(text[5:]) - 1


def encode_case(n, series, candidate, clause):
    tails, offsets, at = b"", [], 32 * 15
    for text in (series, candidate, clause):
        raw = text.encode()
        chunk = len(raw).to_bytes(32, "big") + raw + b"\0" * (-len(raw) % 32)
        offsets.append(at)
        at += len(chunk)
        tails += chunk
    return "0x" + b"".join(int(x).to_bytes(32, "big") for x in list(n) + offsets).hex() + tails.hex()


class Arc:
    def __init__(self):
        self.chain, self.block, self.down, self.wanted = 5042002, 1000, False, True
        self.seat_chain = None
        self.series, self.candidate = "prc_hicp_minr/I25/TOTAL/DE", ""
        self.clause = "The monthly rent follows the all-items consumer price index for Germany."
        self.ref, self.target, self.release = "2024-06", "2025-06", 1
        self.now, self.step, self.round, self.hash = 1798300000, 1, 1, 77

    def answer(self, body):
        if self.down:
            return gl.Response(503, b"busy")
        call = json.loads(body)
        if call["method"] == "eth_chainId":
            out = hex(self.chain)
        elif call["method"] == "eth_blockNumber":
            out = hex(self.block)
        else:
            tx, tag = call["params"]
            assert tx["to"] == SEAT and tag.startswith("0x")
            if not self.wanted:
                return gl.Response(200, json.dumps({"jsonrpc": "2.0", "id": 1, "error": {"code": 3, "message": "execution reverted"}}).encode())
            n = [self.hash, self.step, self.round, month(self.ref), month(self.target), 500000, 100, 1000, self.release, self.now, 0, self.seat_chain or self.chain]
            out = encode_case(n, self.series, self.candidate, self.clause)
        return gl.Response(200, json.dumps({"jsonrpc": "2.0", "id": 1, "result": out}).encode())


def web_of(arc, eurostat):
    def web(url, method, body):
        if url == RPC:
            assert method == "POST"
            return arc.answer(body)
        assert url.startswith("https://ec.europa.eu/eurostat/api/"), url
        return eurostat.answer(url)
    return web


def fair_model(prompt):
    """A model stand-in that compares item labels, as a careful reader would."""
    if "<<<QUOTE\n" in prompt:
        return {"supports": "replaced by" in prompt or "re-based" in prompt.split("<<<QUOTE\n")[1].split("QUOTE>>>")[0]}
    if '"All-items HICP"' in prompt and 'item "Total"' in prompt:
        return {"verdict": "REPLACED_BY", "quote": NOTICE_QUOTE}
    return {"verdict": "UNCLEAR", "quote": ""}


def reset():
    w = gl.world
    w.validator_web, w.validator_llm, w.tamper = None, None, None
    w.sent, w.fetched, w.prompts, w.role, w.inside = [], [], [], "leader", False
    w.llm = fair_model
    gl.message.sender_address, gl.message.value = Address("0x" + "11" * 20), 0
    arc, eurostat = Arc(), Eurostat()
    w.web = web_of(arc, eurostat)
    return arc, eurostat, court_module.IndexClauseCourt(RPC, SEAT, OUTBOX)
