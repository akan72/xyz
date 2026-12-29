"""Project public configuration text from the scanned guest for the browser shell."""
import json
import sys
import tarfile
from pathlib import Path, PurePosixPath

ROOT = PurePosixPath("home/visitor/dotfiles")
FILES = {"README.md", "bash_profile", "bashrc", "gitconfig", "shared.sh", "tmux.conf", "zshrc", "test.md", "ALIASES.md"}


def project(archive):
    files = {}
    total = 0
    with tarfile.open(archive, "r|") as image:
        for entry in image:
            path = PurePosixPath(entry.name)
            if not entry.isfile() or not path.is_relative_to(ROOT):
                continue
            rel = path.relative_to(ROOT)
            if any(p.startswith(".") for p in rel.parts):
                continue
            if str(rel) not in FILES and not (
                rel.parts[0] in {"nvim", "tmux-powerline"} and rel.suffix in {".lua", ".json", ".sh"}
            ):
                continue
            total += entry.size
            if total > 1024 * 1024 or str(rel) in files:
                raise ValueError("Oversized or duplicate demo input")
            files[str(rel)] = image.extractfile(entry).read().decode("utf-8")
    if not {"README.md", "zshrc", "shared.sh", "tmux.conf"} <= files.keys():
        raise ValueError("Missing required dotfiles")
    return files


if __name__ == "__main__":
    Path(sys.argv[2]).write_text(json.dumps(project(sys.argv[1]), sort_keys=True), encoding="utf-8")
