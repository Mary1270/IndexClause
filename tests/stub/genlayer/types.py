import typing

u256 = typing.NewType("u256", int)
u32 = typing.NewType("u32", int)


class Address:
    def __init__(self, raw):
        raw = raw.as_hex if isinstance(raw, Address) else str(raw)
        if len(raw) != 42 or not raw.startswith("0x"):
            raise ValueError("bad address")
        int(raw, 16)
        self.as_hex = raw

    def __eq__(self, other):
        return isinstance(other, Address) and self.as_hex.lower() == other.as_hex.lower()

    def __hash__(self):
        return hash(self.as_hex.lower())


__all__ = ["u256", "u32", "Address"]
