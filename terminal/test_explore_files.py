import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest


class ExploreFiles(unittest.TestCase):
    def test_projection_ignores_secrets_links_and_unrelated_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "guest.tar"
            dest = Path(tmp) / "files.json"
            keep = ["README.md", "zshrc", "shared.sh", "tmux.conf", "nvim/init.lua"]
            with tarfile.open(source, "w") as image:
                for name in keep + [".env", "nvim/.git/hooks/test.lua", "../.ssh/id_rsa", "test.log"]:
                    entry = tarfile.TarInfo("home/visitor/dotfiles/" + name)
                    entry.size = 1
                    image.addfile(entry, io.BytesIO(b"x"))
                link = tarfile.TarInfo("home/visitor/dotfiles/gitconfig")
                link.type = tarfile.SYMTYPE
                link.linkname = "../.gitconfig.local"
                image.addfile(link)
            subprocess.run([sys.executable, Path(__file__).with_name("explore-files.py"), source, dest], check=True)
            self.assertEqual(json.loads(dest.read_text()), dict.fromkeys(keep, "x"))


if __name__ == "__main__":
    unittest.main()
