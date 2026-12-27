"""Reject preview configuration that exposes a production R2 bucket."""
import sys
import tomllib


def main():
    with open(sys.argv[1], "rb") as source:
        config = tomllib.load(source)
    production_buckets = {entry["bucket_name"] for entry in config.get("r2_buckets", [])}
    preview_buckets = {entry["bucket_name"] for entry in config.get("previews", {}).get("r2_buckets", [])}
    if production_buckets & preview_buckets:
        sys.exit("PR previews require a separate R2 bucket from production.")


if __name__ == "__main__":
    main()
