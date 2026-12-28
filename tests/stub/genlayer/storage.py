class _Generic:
    def __init__(self, factory):
        self.factory = factory

    def __getitem__(self, _params):
        return self

    def zero(self):
        return self.factory()


TreeMap = _Generic(dict)
DynArray = _Generic(list)
