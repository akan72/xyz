#!/usr/bin/env python3
"""Keeps only the icon font glyphs that the guest's demo files can draw."""
import sys
import tarfile

from fontTools import subset
from fontTools.ttLib import TTFont

GUEST_TEXT = ("home/visitor/", "usr/local/share/", "etc/motd")

rootfs, font_path = sys.argv[1:]
font = TTFont(font_path)
available = set(font.getBestCmap())
used = set()
with tarfile.open(rootfs) as tar:
    for member in tar:
        if not member.isfile() or not member.name.lstrip("./").startswith(GUEST_TEXT):
            continue
        text = tar.extractfile(member).read().decode("utf-8", "ignore")
        used.update(ord(char) for char in text if ord(char) in available)
if len(used) < 100:
    sys.exit(f"Only {len(used)} icon font glyphs are used in the guest; expected the file tree's icons")
options = subset.Options()
options.layout_features = []
options.drop_tables += ["PfEd"]
options.name_IDs = ["*"]
options.notdef_outline = True
subsetter = subset.Subsetter(options)
subsetter.populate(unicodes=used)
subsetter.subset(font)
font.save(font_path)
print(f"Kept {len(used)} of {len(available)} icon font glyphs")
