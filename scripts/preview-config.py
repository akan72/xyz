"""Writes the Wrangler config that PR previews deploy with: wrangler.toml as
JSON, minus its [build] section, so `wrangler preview` uploads the Worker and
assets the secret-free build job made and runs no build command of its own.
The deploy job runs this from the PR's base commit, so the PR can't change the
config, the bindings, or what runs next to the Cloudflare token.
Usage: python3 scripts/preview-config.py wrangler.toml wrangler.preview.json"""

import json
import sys
import tomllib
from pathlib import Path


def preview_config(toml_text):
    config = tomllib.loads(toml_text)
    config.pop("build", None)
    return config


def main(source, target):
    config = preview_config(Path(source).read_text())
    Path(target).write_text(json.dumps(config, indent=2) + "\n")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("usage: python3 scripts/preview-config.py <wrangler.toml> <out.json>")
    main(sys.argv[1], sys.argv[2])
