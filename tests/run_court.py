"""Runs the real court code once for the EVM end-to-end test: stdin holds what the seat answers, stdout the message."""
import json
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import court_env  # noqa: E402
from court_env import court_module, gl, reset  # noqa: E402

job = json.load(sys.stdin)
court_env.SEAT = job["seat"]
arc, eurostat, _ = reset()


def answer(body):
    call = json.loads(body)
    result = {"eth_chainId": hex(5042002), "eth_blockNumber": hex(job["block"] + 1)}.get(call["method"])
    if call["method"] == "eth_call":
        assert call["params"][0] == {"to": job["seat"], "data": job["data"]}, "the court calls something else"
        if job["result"] is None:
            return gl.Response(200, b'{"error":{"code":3,"message":"execution reverted"}}')
        result = job["result"]
    return gl.Response(200, json.dumps({"result": result}).encode())


arc.answer = answer
court = court_module.IndexClauseCourt(court_env.RPC, job["seat"], job["outbox"])
try:
    ruling = json.loads(court.assess(job["id"]))
    to, name, args, _ = gl.world.sent[0]
    out = {"ruling": ruling, "destination": args[0], "recipient": args[1].as_hex, "payload": "0x" + args[2].hex()}
except gl.vm.UserError as e:
    out = {"error": e.data}
print(json.dumps(out))
