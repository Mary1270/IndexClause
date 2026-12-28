"""The probe that 1 Deploy sends first, built by the real script and run on the stand-in."""
import subprocess
import tempfile
import unittest
import importlib.util

from court_env import COURT_FILE, ROOT, RPC, reset

BUILD = "import('./scripts/court.mjs').then((m) => process.stdout.write(m.webProbe(require('fs').readFileSync(process.argv[1], 'utf8'), process.argv[2])))"


@unittest.skipUnless((ROOT / "node_modules").exists(), "needs npm install")
class Probe(unittest.TestCase):
    def setUp(self):
        self.arc, self.stat, _ = reset()
        source = subprocess.run(["node", "-e", BUILD, str(COURT_FILE), RPC], cwd=ROOT, capture_output=True, text=True, check=True).stdout
        with tempfile.NamedTemporaryFile("w", suffix=".py") as f:
            f.write(source)
            f.flush()
            spec = importlib.util.spec_from_file_location("probe", f.name)
            self.module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(self.module)

    def test_reads_both(self):
        self.assertEqual(self.module.WebProbe().get_seen(), "chain 5042002, 2024-06 98030")

    def test_keeps_the_reason(self):
        self.arc.down = True
        self.assertEqual(self.module.WebProbe().get_seen(), "stop ARC_UNREACHABLE")
        self.arc.down, self.stat.status = False, 503
        self.assertEqual(self.module.WebProbe().get_seen(), "stop EUROSTAT_UNREACHABLE")


if __name__ == "__main__":
    unittest.main()
