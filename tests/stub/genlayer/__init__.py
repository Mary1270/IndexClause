"""Offline stand-in for the parts of the GenVM v0.4 SDK that the court uses. Not a GenVM."""
import inspect as _inspect
import types as _t
from . import types, storage


class _Rollback(Exception):
    pass


class UserError(Exception):
    def __init__(self, data):
        super().__init__(data)
        self.data = data


class Return:
    def __init__(self, calldata):
        self.calldata = calldata


class Disagree(Exception):
    pass


world = _t.SimpleNamespace(web=None, validator_web=None, llm=None, validator_llm=None,
                           contracts={}, sent=[], role="leader", inside=False, tamper=None, fetched=[], prompts=[])


def _run_nondet(leader_fn, validator_fn, /):
    # Storage and messages are out of reach inside the block, as in the live VM.
    world.role = "leader"
    world.inside = True
    try:
        out = leader_fn()
    finally:
        world.inside = False
    if world.tamper:
        out = world.tamper(out)
    world.role = "validator"
    world.inside = True
    try:
        ok = validator_fn(Return(out))
    finally:
        world.role = "leader"
        world.inside = False
    if not ok:
        raise Disagree()
    return out


class Response:
    def __init__(self, status, body):
        self.status, self.headers, self.body = status, {}, body


def _request(url, /, *, method, body=None, headers={}, sign=False):
    # The live SDK takes the url positionally and refuses unknown arguments.
    assert isinstance(url, str) and method in ("GET", "POST")
    world.fetched.append((world.role, method, url, body))
    fn = world.validator_web if world.role == "validator" and world.validator_web else world.web
    return fn(url, method, body)


def _exec_prompt(prompt, *, response_format="text"):
    world.prompts.append((world.role, prompt))
    fn = world.validator_llm if world.role == "validator" and world.validator_llm else world.llm
    return fn(prompt)


vm = _t.SimpleNamespace(UserError=UserError, Return=Return, run_nondet=_run_nondet)
nondet = _t.SimpleNamespace(web=_t.SimpleNamespace(request=_request), exec_prompt=_exec_prompt)
message = _t.SimpleNamespace(sender_address=None, value=0)


class _Write:
    def __call__(self, fn):
        return fn

    def payable(self, fn):
        fn.payable = True
        return fn


public = _t.SimpleNamespace(view=lambda fn: fn, write=_Write())


class _Contract:
    def __new__(cls, *a, **k):
        self = super().__new__(cls)
        for name, hint in cls.__annotations__.items():
            if hasattr(hint, "zero"):
                setattr(self, name, hint.zero())
        return self


contract = _t.SimpleNamespace(Contract=_Contract)


def _contract_interface(decl):
    # The live v0.4 SDK refuses to load an interface whose parameters are not positional-only.
    for part in (decl.View, decl.Write):
        for name, fn in vars(part).items():
            if not name.startswith("_"):
                kinds = {p.kind for p in _inspect.signature(fn).parameters.values()}
                assert kinds <= {_inspect.Parameter.POSITIONAL_ONLY}, name
    write_names = {n for n in vars(decl.Write) if not n.startswith("_")}

    class Sender:
        def __init__(self, address, value):
            self.address, self.value = address, value

        def __getattr__(self, name):
            assert name in write_names, name
            assert not world.inside, "emit inside a nondeterministic block"
            return lambda *args: world.sent.append((self.address.as_hex, name, args, self.value))

    class Proxy:
        def __init__(self, address):
            self.address = address

        def view(self):
            assert not world.inside, "contract call inside a nondeterministic block"
            return world.contracts[self.address.as_hex]

        def emit(self, *, value=0):
            return Sender(self.address, value)

    return Proxy


evm = _t.SimpleNamespace(contract_interface=_contract_interface)
