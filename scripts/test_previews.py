"""Tests for PR previews: scripts/preview-url.sh, scripts/delete-preview.sh,
the [previews] block in wrangler.toml and the two workflows that use them.
Run: python3 -m unittest discover -s scripts"""

import json
import re
import subprocess
import tempfile
import tomllib
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEPLOY = ROOT / ".github/workflows/deploy.yml"
CLEANUP = ROOT / ".github/workflows/pr-preview-cleanup.yml"


def run(args, env=None):
    return subprocess.run(args, cwd=ROOT, env=env, capture_output=True, text=True)


def steps(path):
    """(name, text) of each step in a workflow: from its `- ` line to the next
    step or the end of its job."""
    found, current = [], None
    for line in path.read_text().splitlines():
        if re.match(r"^ {6}- ", line):
            current = [line]
            found.append(current)
        elif current is not None and line.strip() and not line.startswith(" " * 8):
            current = None
        elif current is not None:
            current.append(line)
    named = []
    for lines in found:
        text = "\n".join(lines)
        name = re.search(r"^ {6}[- ] name: (.+)$", text, re.M)
        named.append((name.group(1) if name else "", text))
    return named


# What `wrangler preview --json` prints: asset-upload progress, then the JSON.
PREVIEW_OUTPUT = """\U0001f300 Building list of assets...
✨ Read 52 files from the assets directory /home/runner/work/xyz/xyz/dist
\U0001f300 Starting asset upload...
No updated asset files to upload. Proceeding with deployment...
{
  "preview": {
    "id": "6af3c6b70bae4da09af62508998cab4e",
    "name": "pr-7",
    "urls": [
      "https://pr-7-xyz.akan72.workers.dev"
    ]
  },
  "deployment": {
    "id": "e7999ec3-8f16-4d76-99cb-4c9d69c10c4b",
    "urls": [
      "https://e7999ec3-xyz.akan72.workers.dev"
    ]
  }
}
"""


class PreviewUrlTests(unittest.TestCase):
    def preview_url(self, output):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "preview.log"
            log.write_text(output)
            return run(["sh", "scripts/preview-url.sh", str(log)])

    def test_reads_the_preview_url_after_the_progress_lines(self):
        result = self.preview_url(PREVIEW_OUTPUT)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "https://pr-7-xyz.akan72.workers.dev\n")
        self.assertEqual(result.stderr, "")

    def test_fails_on_stderr_when_there_is_no_preview_url(self):
        # stderr, because the workflow captures stdout as the URL. wrangler's
        # own output is already in the log, so this doesn't show it again.
        result = self.preview_url("✘ [ERROR] Authentication error [code: 10000]\n")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        self.assertIn("didn't report a preview URL", result.stderr)
        self.assertNotIn("Authentication error", result.stderr)

    def test_says_preview_urls_are_off_when_the_preview_has_no_url(self):
        no_urls = '{\n  "preview": { "name": "pr-7", "urls": [] },\n  "deployment": { "urls": [] }\n}\n'
        result = self.preview_url(no_urls)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        self.assertIn("Preview URLs are off", result.stderr)

DELETED = 'echo "Preview \\"pr-7\\" deleted successfully."; exit 0'
MISSING = 'echo "The Preview \\"pr-7\\" was not found."; exit 1'
AUTH_ERROR = 'echo "Authentication error [code: 10000]"; exit 1'


class DeletePreviewTests(unittest.TestCase):
    def delete_preview(self, answer, pr="7"):
        """Runs scripts/delete-preview.sh against a stand-in wrangler that
        prints its arguments, then runs `answer`."""
        with tempfile.TemporaryDirectory() as tmp:
            wrangler = Path(tmp) / "wrangler"
            wrangler.write_text(f'echo "args: $*"\n{answer}\n')
            outputs = Path(tmp) / "github-output"
            outputs.write_text("")
            env = {"PATH": "/usr/bin:/bin", "WRANGLER": f"sh {wrangler}", "GITHUB_OUTPUT": str(outputs)}
            result = run(["sh", "scripts/delete-preview.sh", pr], env=env)
            return result, outputs.read_text()

    def test_deletes_the_worker_preview_without_asking_and_runs_nothing_else(self):
        result, outputs = self.delete_preview(DELETED)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("deleted=true", outputs)
        calls = re.findall(r"^args: .*$", result.stdout, re.M)
        self.assertEqual(calls, ["args: preview delete --name pr-7 --skip-confirmation"])

    def test_treats_a_preview_that_never_existed_as_nothing_to_delete(self):
        result, outputs = self.delete_preview(MISSING)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("deleted=false", outputs)

    def test_fails_loudly_on_any_other_error_so_a_live_preview_never_reads_as_gone(self):
        result, outputs = self.delete_preview(AUTH_ERROR)
        self.assertEqual(result.returncode, 1)
        self.assertIn("may still be live", result.stdout + result.stderr)
        self.assertNotIn("deleted=", outputs)

    def test_refuses_anything_but_a_pr_number(self):
        # Without --name, `wrangler preview delete` picks the git branch's Preview
        for pr in ["", "7 --name main", "../7"]:
            result, outputs = self.delete_preview(DELETED, pr=pr)
            self.assertEqual(result.returncode, 1)
            self.assertNotIn("args:", result.stdout)
            self.assertEqual(outputs, "")

# Binding types a Worker Preview doesn't inherit from production
BINDING_KEYS = [
    "ai", "analytics_engine_datasets", "browser", "d1_databases", "durable_objects", "hyperdrive",
    "images", "kv_namespaces", "queues", "r2_buckets", "ratelimits", "secrets_store_secrets",
    "send_email", "services", "vars", "vectorize", "version_metadata", "workflows",
]


class WranglerConfigTests(unittest.TestCase):
    config = tomllib.loads((ROOT / "wrangler.toml").read_text())

    def test_names_the_one_worker_that_previews_belong_to(self):
        self.assertEqual(self.config["name"], "xyz")

    def test_missing_files_can_reach_markdown_error_negotiation(self):
        self.assertIn("/*", self.config["assets"]["run_worker_first"])
        self.assertEqual(self.config["assets"]["not_found_handling"], "404-page")

    def test_downloads_do_not_invoke_the_worker(self):
        self.assertCountEqual(
            self.config["assets"]["run_worker_first"],
            ["/*", "!/_astro/*", "!/terminal-assets/*", "!/writing/*.pdf"],
        )

    def test_turns_on_preview_urls_but_not_production_on_workers_dev(self):
        # A Worker Preview only gets a URL when the Worker has Preview URLs on;
        # with custom domains, both default to off
        self.assertIs(self.config["preview_urls"], True)
        self.assertIs(self.config["workers_dev"], False)

    def test_declares_every_binding_again_for_previews(self):
        previews = self.config.get("previews", {})
        self.assertEqual(previews.get("r2_buckets"), self.config["r2_buckets"])
        for key in BINDING_KEYS:
            if key in self.config:
                if key == "vars":
                    production = dict(self.config[key])
                    preview = dict(previews.get(key, {}))
                    production.pop("VESTA_LIVE_ENABLED", None)
                    live = preview.pop("VESTA_LIVE_ENABLED", None)
                    self.assertIn(live, ["false", "true"])
                    if live == "true":
                        bindings = previews.get("kv_namespaces", [])
                        production_ids = {b["id"] for b in self.config.get("kv_namespaces", [])}
                        prices = [b for b in bindings if b["binding"] == "VESTA_PRICES"]
                        self.assertEqual(len(prices), 1)
                        self.assertNotIn(prices[0]["id"], production_ids, "Live previews require isolated storage")
                    self.assertEqual(preview, production)
                elif key == "kv_namespaces":
                    production = [b for b in self.config[key] if b["binding"] != "VESTA_PRICES"]
                    preview = [b for b in previews.get(key, []) if b["binding"] != "VESTA_PRICES"]
                    self.assertEqual(preview, production)
                    production_ids = {b["id"] for b in self.config[key] if b["binding"] == "VESTA_PRICES"}
                    preview_ids = {b["id"] for b in previews.get(key, []) if b["binding"] == "VESTA_PRICES"}
                    self.assertTrue(production_ids.isdisjoint(preview_ids), "PR previews must not read production market snapshots")
                else:
                    self.assertEqual(previews.get(key), self.config[key], f"[previews] is missing {key}")


class WorkflowTests(unittest.TestCase):
    def test_http_checks_gate_deployment_without_production_credentials(self):
        workflow = DEPLOY.read_text()
        self.assertIn("needs: [rust, site, endpoints]", workflow)
        endpoints = workflow.split("  endpoints:\n", 1)[1].split("  deploy:\n", 1)[0]
        self.assertNotIn("secrets.", endpoints)
        self.assertIn("r2 object put cigawrette-packs/cig-collection/1.jpg", endpoints)
        self.assertIn("--file public/assets/cig.jpg --local", endpoints)
        self.assertIn("dev --local --ip 127.0.0.1", endpoints)
        self.assertIn("site-files-bin/verify-endpoints http://127.0.0.1:8787 --cig-id=1", endpoints)

    def test_give_the_cloudflare_secrets_only_to_the_deploy_and_delete_steps(self):
        for path, allowed in [(DEPLOY, ["Deploy to production", "Deploy PR preview"]), (CLEANUP, ["Delete preview"])]:
            with_secrets = [name for name, text in steps(path) if "secrets." in text]
            self.assertEqual(with_secrets, allowed, path.name)
            self.assertEqual(path.read_text().count("secrets."), sum(t.count("secrets.") for _, t in steps(path)))

    def test_pr_previews_never_run_wrangler_deploy_or_print_the_preview_json(self):
        preview = dict(steps(DEPLOY))["Deploy PR preview"]
        self.assertNotRegex(preview, r"\bdeploy\b")
        # The JSON reaches the log, where GitHub masks the token owner's
        # email (CLOUDFLARE_EMAIL), and scripts/preview-url.sh reads the URL
        # from it
        self.assertIn("set -euo pipefail", preview)
        self.assertIn('preview --config wrangler.prebuilt.toml --name "pr-${PR_NUMBER}" --json | tee /tmp/preview.log', preview)
        self.assertIn('URL="$(sh scripts/preview-url.sh /tmp/preview.log)"', preview)

    def test_only_the_production_step_runs_wrangler_deploy(self):
        deploys = [name for name, text in steps(DEPLOY) if re.search(r"wrangler\S*\s+deploy\b(?! --dry-run)", text)]
        self.assertEqual(deploys, ["Deploy to production"])
        production = dict(steps(DEPLOY))["Deploy to production"]
        self.assertIn("if: github.event_name == 'push'", production)

    def test_give_every_step_with_the_token_the_email_secret_and_stop_without_it(self):
        # wrangler names the email of the account that owns the token, and
        # GitHub masks a secret only in the log of a job that uses it
        for path in (DEPLOY, CLEANUP):
            for name, text in steps(path):
                if "secrets.CLOUDFLARE_API_TOKEN" not in text:
                    continue
                self.assertIn("CLOUDFLARE_EMAIL: ${{ secrets.CLOUDFLARE_EMAIL }}", text, name)
                guard = text.find(': "${CLOUDFLARE_EMAIL:?')
                self.assertGreater(guard, -1, name)
                first_wrangler = re.search(r"wrangler\s+(preview|deploy)|delete-preview\.sh", text)
                self.assertLess(guard, first_wrangler.start(), f"{name}: the guard comes before wrangler")

    def test_run_blocks_parse_as_bash(self):
        # The shell GitHub runs them with; an apostrophe inside "${X:?...}"
        # once broke a step this way
        for path in (DEPLOY, CLEANUP):
            for name, text in steps(path):
                block = re.search(r"^ {6}[- ] run: \|\n((?: {10}.*\n?|\s*\n)+)", text + "\n", re.M)
                line = re.search(r"^ {6}[- ] run: (?!\|)(.+)$", text, re.M)
                if not (block or line):
                    continue
                body = re.sub(r"^ {10}", "", block.group(1), flags=re.M) if block else line.group(1)
                check = subprocess.run(["bash", "-n"], input=body, capture_output=True, text=True)
                self.assertEqual((check.returncode, check.stderr), (0, ""), f"{path.name}: {name}")

    def test_cleanup_deletes_through_the_script(self):
        self.assertIn('sh scripts/delete-preview.sh "${PR_NUMBER}"', dict(steps(CLEANUP))["Delete preview"])

    def test_run_only_the_wrangler_that_the_lockfile_pins(self):
        package = json.loads((ROOT / "package.json").read_text())
        self.assertRegex(package["devDependencies"]["wrangler"], r"^\d+\.\d+\.\d+$")
        lock = json.loads((ROOT / "package-lock.json").read_text())
        self.assertEqual(lock["packages"]["node_modules/wrangler"]["version"], package["devDependencies"]["wrangler"])
        for path in (DEPLOY, CLEANUP):
            text = path.read_text()
            self.assertNotIn("wrangler@", text, path.name)
            self.assertNotIn("npx --yes", text, path.name)
            calls = re.findall(r"(\S+\s+\S+\s+)wrangler\s+(?:deploy|preview|dev|r2)\b", text)
            for call in calls:
                self.assertEqual(call.split()[-2:], ["npx", "--no"], f"{path.name}: {call}")

    def test_npm_never_runs_dependency_install_scripts(self):
        # A dependency's postinstall would run before the deploy steps, in the
        # job that holds the token
        self.assertIn("ignore-scripts=true", (ROOT / ".npmrc").read_text().splitlines())

    def test_deploy_job_builds_nothing_and_ships_the_tested_build(self):
        # Comments may name a build command; only the steps matter here.
        workflow = re.sub(r"^\s*#.*\n", "", DEPLOY.read_text(), flags=re.M)
        endpoints = workflow.split("  endpoints:\n", 1)[1].split("  deploy:\n", 1)[0]
        deploy = workflow.split("  deploy:\n", 1)[1]
        self.assertIn("actions/upload-artifact@", endpoints)
        self.assertLess(endpoints.index("terminal/build.sh"), endpoints.index("npm run build"))
        self.assertNotIn("endpoint test fixture", endpoints)
        self.assertIn("actions/download-artifact@", deploy)
        self.assertIn("path: ${{ runner.temp }}/worker", deploy)
        self.assertIn('mv "$RUNNER_TEMP/worker/$d" "$d"', deploy)
        for build_step in ("cargo ", "worker-build", "npm run build", "rust-cache", "astro", "terminal/build.sh"):
            self.assertNotIn(build_step, deploy)
        self.assertLess(deploy.index("sh scripts/no-build-config.sh"), deploy.index("secrets."))
        for name in ("Deploy to production", "Deploy PR preview"):
            for call in re.findall(r"wrangler (?:deploy|preview)\b[^\n]*", dict(steps(DEPLOY))[name]):
                self.assertIn("--config ", call, f"{name}: {call}")
                self.assertNotIn("--config wrangler.toml", call, f"{name}: {call}")

    def test_no_build_config_drops_only_the_build_table(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "wrangler.prebuilt.toml"
            subprocess.run(["sh", str(ROOT / "scripts/no-build-config.sh"), str(ROOT / "wrangler.toml"), str(out)], check=True)
            deployed = tomllib.loads(out.read_text())
        expected = tomllib.loads((ROOT / "wrangler.toml").read_text())
        self.assertIn("build", expected)
        del expected["build"]
        self.assertEqual(deployed, expected)

    def test_dont_leave_the_github_token_in_git_config(self):
        for path in (DEPLOY, CLEANUP):
            for name, text in steps(path):
                if "actions/checkout@" in text:
                    self.assertIn("persist-credentials: false", text, f"{path.name}: {name or text.splitlines()[0]}")

    def test_give_every_top_level_block_a_value(self):
        # GitHub rejects a workflow with an empty top-level block (say, `env:`
        # after its last variable is removed) and runs none of its jobs
        for path in (DEPLOY, CLEANUP):
            lines = path.read_text().splitlines()
            for i, line in enumerate(lines):
                if re.match(r"^[\w-]+:\s*$", line):
                    rest = [l for l in lines[i + 1 :] if l.strip() and not l.lstrip().startswith("#")]
                    self.assertTrue(rest and rest[0].startswith(" "), f"{path.name}: {line} is empty")


if __name__ == "__main__":
    unittest.main()
