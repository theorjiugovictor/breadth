# breadth

**The understanding layer for AI-written systems.**

Writing code used to be the slow part of software, so understanding kept pace. Now an agent writes 2,000 lines in minutes, and the team's mental model of the system falls further behind with every merge. That gap is **comprehension debt** and epistemic stress: code that works and ships, but that nobody can explain. It grows like tech debt, and it stays invisible until an incident.

breadth keeps people in the loop. It maps what a system actually does (calls, data reads and writes, endpoints, messages, infrastructure, real traces) and shows every change as a change in behaviour, not in lines.

![What an agent-written pull request changes, on the breadth canvas](docs/img/diff.png)

- **Graph diffs on every pull request.** Instead of reading 40 changed files, the reviewer sees what the change *does*: "`mark_refunded` now writes to postgresql (UPDATE orders)", "`create_refund` now calls api.stripe.com", "`charge` no longer calls `risk_score`: a check was removed", "new loop doing a database read per order". A [GitHub Action](#graph-diffs-on-pull-requests) posts it as a PR comment with a picture. Review becomes judging intent instead of reading code.
- **Ground truth for agents.** Through the [MCP server](#mcp-the-graph-as-tools-for-the-agent), an agent can ask "what depends on this?" before it edits, and "what did my change do?" before it says it is done, instead of guessing from a few files.
- **Watch your coding agent build.** `breadth watch` keeps the canvas live while Claude Code, Copilot, Cursor, Gemini CLI, Windsurf, Antigravity, Codex or a person edits. New and changed functions light up as they are written, even before they are saved, next to the task that caused them. See [Live mode](#live-mode-watch-a-coding-agent).
- **Every kind of flow**, not just HTTP: function calls, shared state, database reads and writes, HTTP between services, Kafka topics, Kubernetes networking, Terraform dependencies and security group rules. Drill down from system to service, module, file, class and function.
- **Replay real runs.** Import OpenTelemetry traces and step through a request with the real input and output at every node.
- **Problems you can see.** Rules flag N+1 queries, repeated work, missed parallelism, dead code, duplicate logic, unused infrastructure, contract drift, unhandled errors and personal data sent to third parties. See [Insights](#insights).
- **One graph format, fully local.** Collectors write [`flowgraph.json`](schema/flowgraph.schema.json) and the UI only reads it. Zero config, and nothing leaves your machine. LLM features are optional and work with any provider.

**Try it without installing anything:** the [landing page](https://theorjiugovictor.github.io/breadth/) has a box where you paste a public GitHub repository. It is scanned in your browser: files come straight from GitHub and are parsed in a Web Worker with tree-sitter compiled to WebAssembly. No server is involved and nothing is uploaded.

## Install

Requires Node 20 or newer.

```sh
npm install -g @theorjiugovictor/breadth   # or run it once: npx @theorjiugovictor/breadth scan .
```

The npm package is published by the [release workflow](.github/workflows/release.yml) when a version tag is pushed. Until the first release, or to hack on it, build from source:

```sh
git clone https://github.com/theorjiugovictor/breadth
cd breadth
npm install
npm run build          # builds the UI and bundles the CLI into cli/dist/breadth.mjs
npm link -w cli        # puts `breadth` on your PATH (optional)
```

Without `npm link`, run `node /path/to/breadth/cli/dist/breadth.mjs` instead of `breadth`. (The unscoped npm name `breadth` belongs to someone else, so `npx breadth` is not this tool.)

### Releasing

1. `npm version 0.2.0 -w cli --no-git-tag-version`, commit, push.
2. `git tag v0.2.0 && git push origin v0.2.0`.

The release workflow checks that the tag matches `cli/package.json`, runs the tests, publishes `@theorjiugovictor/breadth` to npm (when the `NPM_TOKEN` repository secret is set) and creates a GitHub release with the tarball. It also moves the major tag (`v0`) to a commit that includes the built CLI. Workflows that use `theorjiugovictor/breadth@v0` then start in seconds instead of building breadth on every run. `@main` keeps working and builds from source.

## Quick start

```sh
cd ~/code/some-repo
breadth scan .                 # writes flowgraph.json
breadth serve                  # opens http://127.0.0.1:4321
```

Add runtime data from OpenTelemetry:

```sh
breadth import-traces traces.otlp.json --merge flowgraph.json
breadth serve
```

Then switch the top bar to **Trace**, pick an execution and press play (or use ← / →).

### The demo

```sh
npm run demo        # builds the demo graphs and serves the shop example
```

`examples/shop` is a small shop with four services: a TypeScript gateway (Express), orders (Python/FastAPI), payments (Python/Flask) and notifier (TypeScript, Kafka consumer). It also includes Postgres, Kafka, the Terraform for its AWS platform, Kubernetes manifests and two recorded checkouts (one paid, one declined) in [`examples/shop/traces/checkout.otlp.json`](examples/shop/traces/checkout.otlp.json).

After the merge, each service is a single node across all layers:

- **Code:** its source directory.
- **Infrastructure:** its Kubernetes Deployment.
- **Runtime:** its OpenTelemetry service.

Every trace step lands on the function that produced it. `npm run demo:build` also writes `examples/breadth.flowgraph.json`, which is breadth scanning itself.

## Graph diffs on pull requests

```sh
breadth diff                       # working tree vs the merge base with main
breadth diff --base v1.4 --head v1.5 -o change.json   # two refs; open the result with `breadth serve change.json`
breadth diff before.json after.json                   # two saved graphs
```

breadth scans both versions (the base is read with `git archive`, so your working tree is never touched), compares the graphs, and describes the difference as behaviour, most important first:

| Severity | Examples |
| --- | --- |
| High | a call to a check removed (`auth`, `verify`, `risk`, `limit`, …), new writes to a datastore, new external API calls, a new loop calling something that does I/O, a changed signature with callers, new or removed endpoints and services, a removed function that unchanged code still calls. Infrastructure: something newly reachable from the internet (a database port, SSH), a store made public, encryption at rest or deletion protection turned off, a role granted `*` or `s3:*` on everything, new write access through IAM, a datastore removed, renamed or (with a plan) replaced |
| Medium | new reads, new publishes and consumers, calls between services, removed call paths, shared state modified. Infrastructure: new firewall paths between workloads, new read access through IAM, changed sizes and versions (`instance_class db.t4g.medium → db.r6g.large`) |
| Low | new packages, new findings of low severity, new IAM attachments, routes and other plumbing |

New insights (an N+1 query, an unhandled external call) are listed as changes too. The output is a terminal summary, a PR-ready markdown comment with a Mermaid picture (`--markdown`), JSON (`--json`), or a diff graph (`-o`). In the canvas, a diff graph opens on a **Changes** tab: new nodes are green, removed ones red and dashed, edited ones amber, and clicking a change shows it in place. The [live demo](https://theorjiugovictor.github.io/breadth/app/?graph=graphs/shop-pr.json) has one: an agent-written "bulk refunds" PR that also quietly drops the fraud check, grants itself `s3:*` on everything and opens Postgres to the internet.

### In GitHub Actions

```yaml
# .github/workflows/breadth.yml
name: breadth
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  map:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: theorjiugovictor/breadth@main
        # with:
        #   path: services        # scan a subfolder
        #   fail-on: high         # fail the check on high-severity behaviour changes
```

The action posts one comment per pull request and updates it on every push, writes the same summary to the job page, and uploads the diff graph as an artifact. Pull requests from forks get a read-only token, so for those the summary is on the job page only.

### Compared with the request

An agent asked to "add bulk refunds" that also drops the fraud check has done two things, and only one was asked for. With `--intent` (or `check-intent: true` in the action, which uses the pull request's title and description), an LLM compares the request with the list of behaviour changes. The comment then gets a section on top:

> #### Compared with the request
> > Adds bulk refunds, but also removes the fraud check from charges and opens Postgres to the internet.
>
> **Not in the request** (2):
> - 🔴 charge no longer calls risk_score: a check was removed · fraud check removed, not asked for
> - 🔴 postgresql is now reachable from the internet (tcp/5432) · unrelated to refunds

```sh
breadth diff --intent "Add bulk refunds for support agents" --llm-provider anthropic
```

```yaml
      - uses: theorjiugovictor/breadth@main
        with:
          check-intent: true
          llm-provider: anthropic
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

Only the request text and the behaviour-change sentences are sent, never source code. Any provider `breadth llm` lists works, including local ones (Ollama, LM Studio). The result is advice: the changes themselves come from the graphs, not from the model.

### Terraform

breadth reads `.tf` files directly, so a Terraform pull request gets the same comment with no extra setup:

> - 🔴 postgresql is now reachable from the internet (tcp/5432): PostgreSQL (5432)
> - 🔴 shop-payments is now allowed s3:* on *
> - 🔴 payments can now write to shop-refund-receipts (IAM: s3:*)
> - 🔴 encryption at rest is turned off for orders (aws_db_instance)
> - 🟠 orders (aws_db_instance): instance_class db.t4g.medium → db.r6g.large

The configuration alone does not say what an apply will *do* to existing resources. A rename or an engine change can mean a database is destroyed and recreated. To get that too, make a plan in the workflow and pass it in:

```yaml
      - uses: hashicorp/setup-terraform@v3
      - run: |
          terraform -chdir=infra/prod init -input=false
          terraform -chdir=infra/prod plan -input=false -out=tfplan
          terraform -chdir=infra/prod show -json tfplan > "$RUNNER_TEMP/prod.plan.json"
      - uses: theorjiugovictor/breadth@main
        with:
          terraform-plan: |
            infra/prod=${{ runner.temp }}/prod.plan.json
```

The comment then says `applying the plan replaces orders-db because engine changed: the data in it is lost unless restored from a backup`. On the command line this is `breadth diff --plan infra/prod=plan.json` (also `breadth scan --plan`). Leave out the `dir=` and breadth matches the plan to the root module it fits best. A `terraform show -json` plan saved in the repository next to the `.tf` files is picked up on its own.

## Systems in several repositories

A distributed system rarely lives in one repository. A **workspace** puts them back together: one graph, with the calls between repositories drawn, and pull requests that know who in the other repositories depends on what they change.

`breadth.workspace.json` (anywhere; paths are relative to it):

```json
{
  "repos": [
    { "name": "orders",   "path": "../orders" },
    { "name": "payments", "git": "https://github.com/acme/payments", "ref": "main" },
    { "name": "web",      "graph": "https://raw.githubusercontent.com/acme/web/breadth-graph/flowgraph.json" },
    { "name": "infra",    "path": "../infra" }
  ]
}
```

| Member | How it is read |
| --- | --- |
| `path` | scanned from disk |
| `git` | shallow clone at `ref`, cached in `~/.cache/breadth` and fetched again each time, with git's own credentials |
| `graph` | a graph the repository published (a file or URL; `BREADTH_GRAPH_TOKEN` is sent as a bearer token if set). Nothing is cloned |

```sh
breadth scan breadth.workspace.json -o system.json   # one canvas for the whole system
breadth diff --workspace ../breadth.workspace.json   # in one repository: its change, among the others
```

Every path carries its repository's name (`orders/app/main.py`), so nothing clashes. Calls between repositories are matched like calls inside one: HTTP calls by service name (`http://orders:8080/refunds` reaches `POST /refunds` in `orders`), gRPC by service and method (a repository with only generated stubs is matched with the `.proto` another one keeps), topics and cloud resources by name, and a shared Terraform or Kubernetes repository with the code that runs on it.

In a pull request, the changes are about that repository's code, and each one names what depends on it elsewhere:

> 🔴 GetProduct was removed, but code that did not change still calls it · **used by `checkoutservice`, `frontend`**: prepOrderItems (`checkoutservice/main.go`), getProduct (`frontend/rpc.go`)

**Publishing graphs from CI.** Scanning every repository on every pull request does not scale, and needs read access to all of them. Instead, each repository publishes its own graph when its main branch changes, and the others list it as a `graph` member:

```yaml
# in each repository: .github/workflows/breadth-publish.yml
on:
  push:
    branches: [main]
permissions:
  contents: write
jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: theorjiugovictor/breadth@main
        with:
          mode: publish            # breadth scan --as <repository name>, pushed to the breadth-graph branch
```

and in the pull request workflow, `workspace: breadth.workspace.json` (plus `workspace-token` when `git` members are private repositories). `breadth scan . --as orders` does the same by hand.

## Comprehension debt

Code that works but nobody has looked at is the debt breadth exists for, so it can measure it. A **behaviour unit** is a function, an endpoint or a significant infrastructure resource. Its fingerprint covers what it does: signature, calls, reads, writes, publishes, settings and exposure. Line numbers and formatting don't count. `breadth review` records the fingerprints someone reviewed in `.breadth/ledger.json`. Commit that file so the team shares it. When behaviour changes, its fingerprint changes and it counts as unreviewed again.

```sh
breadth review --all                 # once: adopt today's code as known
breadth debt                         # unreviewed behaviour per service, riskiest first
breadth review --changed --by alice  # after reviewing a branch: record what it changed
breadth debt --record                # add a snapshot to the history (shows the trend)
breadth debt --fail-above 30         # exit 2 in CI above 30%
```

```
Comprehension debt: 28.8% of behaviour, weighted by risk, has not been reviewed (+28.8 since 4f2c1a9)
16 of 67 behaviours unreviewed

  service         unreviewed   debt
  payments              6/10  63.2%
  orders                6/22  31.8%
  infrastructure        4/24    25%

Riskiest unreviewed behaviour:
  ●●● refund  services/orders/app/payments.py:14
  ●●● mark_refunded  services/orders/app/repository.py:50
```

Units that do I/O, hold data or widen access weigh three times plain logic. When the repository has a ledger, the PR comment adds a line such as `🧠 15 behaviours in this change are not in the comprehension ledger yet. Unreviewed behaviour overall: 0% → 28.8%`.

To record reviews automatically, run the action in `review` mode when a pull request is approved. It records the branch's changes as reviewed by the approver and pushes the ledger to the branch:

```yaml
on:
  pull_request_review:
    types: [submitted]
jobs:
  record:
    if: github.event.review.state == 'approved'
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: actions/checkout@v4
        with:
          ref: ${{ github.event.pull_request.head.ref }}
          fetch-depth: 0
      - uses: theorjiugovictor/breadth@main
        with:
          mode: review
```

## From requirement to evidence

breadth can hold the whole chain in one graph: what was promised (a spec), the code that implements it, the tests and experiments that check it, and the evidence that supports or contradicts it. Nodes for requirements, scenarios and evidence are `artifact` nodes with a `role`. The links between them are edges with a `relation` (`implements`, `verifies`, `targets`, `supports`, `contradicts`, ...), drawn in indigo and never mistaken for traffic. This is the `resilience-v1` profile.

**This layer is optional.** Without specs, breadth works exactly as before: no requirement nodes, no spec findings, nothing about specs in pull request comments. It switches on when one of these is in the repository:

| Format | Read from |
| --- | --- |
| [OpenSpec](https://github.com/Fission-AI/OpenSpec) | `openspec/specs/<capability>/spec.md`, `openspec/changes/<change>/` (proposal, tasks, delta specs), `openspec/changes/archive/` |
| [Spec Kit](https://github.com/github/spec-kit) | `specs/<NNN-feature>/spec.md` and `tasks.md` (user stories with Given/When/Then, `FR-xxx`, `SC-xxx`). Only folders that look like Spec Kit; a plain `specs/` of tests is left alone |
| [Kiro](https://kiro.dev) | `.kiro/specs/<feature>/requirements.md` and `tasks.md` (numbered requirements, EARS acceptance criteria) |

**Specs.** All three are read as written. Three optional lines connect a requirement or scenario to the rest of the graph, and success criteria in `THEN` lines become checkable:

```markdown
### Requirement: Checkout survives a slow database
Placing an order SHALL keep working while Postgres is slow.
Implemented by: create_order, POST /orders
Target: service orders

#### Scenario: Postgres latency
- **WHEN** Postgres adds 100 ms to every query for 10 s at 10 req/s
- **THEN** p95 <= 300 ms and errors <= 1 % during and after the fault
Verified by: services/orders/tests/test_resilience.py::test_postgres_latency
```

References can be a function, `file.py#qual`, `path::test`, a route (`POST /orders`), `service x` or any node id. Tests can also point back themselves: `@pytest.mark.requirement("...")`, `@Verifies("...")` (Java), or `verifies: ...` in a docstring. References that match nothing are reported, which is how a renamed handler shows up as a broken promise.

**Evidence.** A run record in `.breadth/runs/<id>.json` says which scenario was exercised, when and how, and what was measured. breadth judges it against the scenario's criteria on every scan: **supports**, **contradicts**, or **inconclusive** when a criterion was not measured. The verdict is computed, never guessed. `breadth evidence` records runs for you, measuring the window from a live source:

```sh
# after a 10-minute chaos experiment against orders
breadth evidence "Postgres latency" --service orders --endpoint "POST /orders" --from 10m --live datadog --fault "Postgres +100 ms" --approved-by dana
✔ supports: Postgres latency
   ✓ p95_ms 140 (<= 300)
   ✓ error_pct 0.4 (<= 1)
   recorded .breadth/runs/2026-10-23-09-50-postgres-latency.json
```

Each run stores the source snapshot (git revision and a digest of every file) and the **behaviour fingerprint** of the service it is about. When that service's calls, data access or endpoints change, the `evidence-status` insight reports the evidence as stale ("about older behaviour of orders"), and a pull request that causes it says so. Contradicted requirements, requirements nothing verifies, and dangling references are reported too. `--results p95_ms=180,error_pct=0.4` records measurements from any other tool, and `--fail-on contradicts` gates CI on the verdict.

A window also holds everyone else's traffic. To judge only the experiment's own requests, stamp them with a run id (have the load generator set `breadth.run_id` on its spans or as baggage copied onto spans) and pass `--run-id chaos-42` (`--run-attr` names a different attribute). Datadog filters on it, Tempo and Jaeger measure from the traces that carry it, and Prometheus needs the attribute as a span-metrics dimension (`sources.prometheus.runLabel`). The filter is saved in the run record.

**Pull requests against their spec change.** `breadth diff` finds the spec change a pull request implements: by branch name (Spec Kit names branches after the feature), by the spec files it edits, by code it links to a requirement, by a mention in the PR title or description (`--pr-text-file`, which the action passes), or explicitly with `--spec-change <id>`. The comment then shows the change's tasks and how many requirements have code, and lists every behaviour change outside it: anything not reached from the code or targets its requirements name. With `--intent`, the change's requirements are added to the request the LLM compares against. A repository with specs but none matching says so in one line; one without specs sees nothing.

```markdown
#### Against the spec
**OpenSpec change `add-bulk-refunds`**: Add bulk refunds · tasks 1/3 · requirements implemented 2/2 (2 by this pull request)

**Outside the spec change** (4): not reached from the code or targets its requirements name.
- 🔴 postgresql is now reachable from the internet (tcp/5432): PostgreSQL (5432)
- 🔴 shop-payments is now allowed s3:* on *
```

The `spec-lifecycle` insight reports changes whose tasks are all ticked while code they name does not exist, changes being built while requirements still say `[NEEDS CLARIFICATION]`, and finished OpenSpec changes that are still open. Task progress is also counted per requirement where the tasks say which one they serve (Spec Kit's `[US1]` labels, Kiro's `_Requirements: 1.2_` lines). Agents get `breadth_requirements` over MCP: what a function implements or verifies, with its scenarios, tests and evidence.

## Live data: traces and traffic from running systems

Two ways in. Neither needs a vendor agent, and nothing is sent anywhere.

**Push (OpenTelemetry).** `breadth watch` accepts OTLP/HTTP on its own port, protobuf or JSON, gzip or not. `--otlp-port 4318` also listens on the standard port. Point any SDK or Collector at it and traces appear on the live canvas, linked to the functions that produced them:

```sh
breadth watch --otlp-port 4318
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 python app.py
breadth receive --merge flowgraph.json   # without the canvas: merge traces into a graph file as they arrive
```

**Pull (your observability backend).** `breadth pull` reads recent traces and traffic (request rate, p95, error rate per endpoint) from Datadog, Prometheus (OpenTelemetry span metrics by default; any PromQL), Grafana Tempo, Jaeger, Honeycomb (Query Data API) or Loki (JSON request logs with `method`, `route`, `status`, `duration_ms` fields by default; any LogQL). Datadog, Tempo and Jaeger give traces; all of them give traffic:

```json
{
  "sources": {
    "datadog": { "site": "datadoghq.eu", "env": "prod", "apiKeyEnv": "DD_API_KEY", "appKeyEnv": "DD_APP_KEY" },
    "prometheus": { "url": "https://prometheus.internal", "tokenEnv": "PROM_TOKEN" },
    "tempo": { "url": "http://tempo:3200" },
    "honeycomb": { "apiKeyEnv": "HONEYCOMB_API_KEY", "dataset": "__all__" },
    "loki": { "url": "http://loki:3100", "orgId": "tenant-1" },
    "services": ["orders", "payments"]
  }
}
```

```sh
breadth pull datadog --since 1h            # traces as executions, traffic on endpoints and services
breadth watch --live datadog --every 60s   # keep it current on the live canvas
breadth diff --live datadog                # traffic on every changed endpoint and function in the PR comment
```

Keys are only ever read from the environment variables the config names. Access is read only, and breadth says what it reads before it reads it. With traffic on the graph:

- the PR comment shows the blast radius of each change (`charge no longer calls risk_score · 📈 1.2k req/min, p95 180 ms, 3.1% errors via POST /checkout`). A changed helper inherits the traffic of the endpoints that reach it.
- the `unexercised` insight lists endpoints that got no requests while their service did.
- `breadth evidence --live` measures experiment windows.

In the GitHub Action, set `live: datadog` (and `live-since`) and pass the keys in the step's `env`.

## Live mode: watch a coding agent

```sh
cd ~/code/some-repo
breadth watch                  # scans, serves http://127.0.0.1:4321 and keeps watching
```

Every save triggers an incremental rescan (unchanged files come from a cache), and the browser updates over Server-Sent Events without losing your place:

- Functions, endpoints and files that just appeared get a **new** badge; changed ones get **edited**. A folder or file card lights up when something inside it changed.
- With **Follow** on (the default), the canvas opens the level where the latest change happened.
- The **Live** tab lists each change (what was added, edited or removed, and any new insights it caused, such as dead code or an N+1 query) next to the task that led to it.

This works with any agent or editor, because it watches the files. Three optional add-ons do more:

| | What it adds | Setup |
| --- | --- | --- |
| **Hooks** | The agent's task (your prompt) in the feed, and its edits credited to it | `breadth connect <agent> --write` |
| **Editor extension** | Edits appear before they are saved (agents in the editor often leave files unsaved while you review) | `breadth editor install` |
| **MCP server** | The agent can ask breadth about the code (callers, impact of a change, insights) and report what it is working on | written by `breadth connect` too |

### Connect your agent

Run this in your project. It merges into the agent's project config files and keeps your own entries; run it again at any time. Leave out `--write` to just print what to add.

```sh
breadth connect claude --write        # or: copilot cursor gemini windsurf antigravity codex, or all
```

| Agent | Hooks file | Task (prompt) | Edits | MCP config |
| --- | --- | --- | --- | --- |
| Claude Code | `.claude/settings.json` | `UserPromptSubmit` | `PostToolUse` (Edit, Write, …) | `.mcp.json` |
| GitHub Copilot (VS Code agent mode) | `.github/hooks/breadth.json` | `UserPromptSubmit` | `PostToolUse` | `.vscode/mcp.json` |
| Cursor | `.cursor/hooks.json` | `beforeSubmitPrompt` | `afterFileEdit` | `.cursor/mcp.json` |
| Gemini CLI | `.gemini/settings.json` | `BeforeAgent` | `AfterTool` (write_file, replace) | `.gemini/settings.json` |
| Windsurf (Cascade) | `.windsurf/hooks.json` | `pre_user_prompt` | `post_write_code` | `~/.codeium/windsurf/mcp_config.json` (printed, not written) |
| Antigravity | `.agents/hooks.json` | via MCP `breadth_report_task` | `PostToolUse` (write_to_file, replace_file_content, …) | Agent panel › MCP servers › raw config (printed) |
| Codex | `.codex/hooks.json` | `UserPromptSubmit` | `PostToolUse` (apply_patch) | `.codex/config.toml` |

Notes:
- Every hook runs `breadth hook`, which reads the event on stdin, recognises the agent from its format, forwards the event to `breadth watch` and exits 0 straight away. If `breadth watch` is not running it does nothing, so the agent is never blocked.
- VS Code also runs the hooks in `.claude/settings.json`. When both are configured, breadth shows each prompt once.
- Copilot hooks are a VS Code preview feature. Codex asks you to trust new hooks once (`/hooks`).
- Any other tool can report too: pipe `{"files": [...], "prompt": "..."}` to `breadth hook --agent Name`, or POST it to `http://127.0.0.1:4321/api/activity` with the header `x-breadth: 1`. Endpoints that change state or call an LLM require that header, so other web pages cannot trigger them.

### See edits before they are saved

```sh
breadth editor install                # VS Code, Cursor, Windsurf, Antigravity (whichever is on PATH)
```

The **breadth live** extension sends unsaved editor buffers to `breadth watch` (only to `127.0.0.1`, and only while it runs). The canvas then follows typing and agent edits that are still waiting for review. Changes scanned from unsaved text are tagged **unsaved** in the feed. When a buffer is saved or closed, the file on disk is used again. If your editor's command is not on PATH, use *Extensions › … › Install from VSIX* with the file from `breadth editor path`.

### MCP: the graph as tools for the agent

`breadth mcp` is a Model Context Protocol server (stdio). Its tools work for any MCP-capable agent:

| Tool | What the agent gets |
| --- | --- |
| `breadth_changes` | What the agent's own change does in behaviour, compared with a git ref (see [Graph diffs](#graph-diffs-on-pull-requests)). The server's instructions ask the agent to check it before finishing |
| `breadth_report_task` | Puts a one-line summary of the task in the live feed (the only way to get Antigravity's task in) |
| `breadth_overview` | Top-level structure, counts and the main insights of the repository |
| `breadth_find` | Functions, classes, files, endpoints and datastores by name or path |
| `breadth_node` | Where a node lives, its inputs and outputs, callers, callees, data reads and writes, and insights |
| `breadth_impact` | Everything that depends on a node, up to N hops, and the endpoints it is reachable from |
| `breadth_requirements` | The spec requirements a node implements or verifies, with scenarios, success criteria, tests and evidence; or every open spec change. One line for repositories without specs |
| `breadth_insights` | Findings, optionally for one file or folder |
| `breadth_target_plan` | The sketch from [Architect mode](#architect-mode-plan-a-change-before-it-is-built): whether it is approved, your answers, what is already built and what remains |
| `breadth_sketch` | Draws on that sketch: components, wires, removals, rules and questions for you |
| `breadth_ontology` | The concepts and rules in [`breadth.ontology.json`](#ontology-name-the-concepts-and-certify-the-rules), and which certified rules are broken now |

MCP does not replace hooks. An MCP server hears from the agent only when the agent decides to call a tool, so it cannot observe edits; hooks and file watching capture those. What MCP adds is the other direction: the agent can use the graph instead of reading every file, and can say what it is doing. When `breadth watch` is running, the tools read its live graph. Otherwise they scan the project themselves.

## Architect mode: plan a change before it is built

The other views show what the code does now. Architect mode holds a sketch of what it should become. You and your coding agent draw on the same sketch, and nothing is built until you approve it.

1. Run `breadth watch` and choose **Architect 3D** in the top bar.
2. Write what you want to change. Then draw it yourself, let the agent draw first, or do both:
   - **By hand:** add a component, **Wire** two nodes, mark a node to **Remove**, or pin a rule with **Must reach** and **Must be guarded**.
   - **Ask my agent to draw** copies a prompt for your coding agent, which draws on the sketch through [MCP](#mcp-the-graph-as-tools-for-the-agent). With an [LLM configured](#llm-features-off-by-default) the button is **Draft with AI** and draws directly.
3. Keep, change or remove what the agent suggested (marked **agent**), and answer its questions.
4. Press **Approve and send**, and tell your agent to build the approved plan. It reads the plan with `breadth_target_plan`, builds it, and calls the tool again to see what remains.

The sketch is saved as you draw, in `.breadth/target-plan.json`. If you and the agent edit at the same moment, both edits are kept. Any edit after an approval turns the sketch back into a draft. An agent cannot approve a sketch through MCP, and the tools tell it not to build a draft, but that is an instruction to the agent and not a lock on your files.

The code stays the source of truth. Architect mode never edits it.

**Plan completion** is the percentage of planned additions and removals that breadth finds in the scanned code. If 3 of 4 items are there, it shows 75%. It checks structure only: it does not say that the code is correct or tested. Broken rules are listed separately, so a plan is finished when it reaches 100% with no violations and no rule left unchecked.

## Ontology: name the concepts and certify the rules

`breadth.ontology.json` is an optional file that you commit with your code. It holds two things that a scan cannot know for certain:

- **Concepts** link a business term to the code behind it, so an agent can search for "refunds" and find the right functions.
- **Invariants** are rules about the structure that must stay true.

```sh
breadth ontology draft          # scans the code and writes a first draft
breadth ontology check          # checks the certified rules; exits with code 2 if a high-severity rule is broken or cannot be checked
```

Everything in the draft has `"status": "draft"` and is not enforced. Read each rule and change its status to `"certified"` when you agree with it. From then on, a broken rule also appears in `breadth diff`, in the pull request comment and in the MCP tools.

| Rule | Meaning |
| --- | --- |
| `must_traverse` | `from` must be able to reach `through`, for example `charge` must reach the fraud check |
| `must_be_guarded` | Every call path to `target` must call `by` on the way, for example no Stripe charge without the fraud check. Add `from` to look at one starting point only |
| `must_not_call` | `from` must not reach `target`, directly or through other nodes |
| `must_not_reach_external` | `from` must not reach an external API, except those in `allow` |

```json
{
  "id": "inv:no-charge-without-fraud-check",
  "name": "no charge without a fraud check",
  "description": "Money only moves after the payment is scored.",
  "severity": "high",
  "rule": {
    "type": "must_be_guarded",
    "target": "code:fn:services/payments/app/stripe_client.py#create_charge",
    "by": "code:fn:services/payments/app/fraud.py#risk_score"
  },
  "status": "certified"
}
```

A rule about a service, module or file covers the functions inside it. You can use a node id, the end of an id (`fraud.py#risk_score`) or a plain name. A name that matches several nodes is not guessed.

**A rule that cannot be checked is not a pass.** When a rule names something that is missing or ambiguous, `breadth ontology check` lists it with a `?` and counts it as a failure at its severity. `breadth diff` reports it when the change is what caused it, for example by renaming the function.

`must_traverse` proves that a path to the check exists. `must_be_guarded` looks for a path without it, so it is the one to use for safety checks. It has limits too: it does not see the order of calls inside one function, whether the result of the check is used, or dynamic calls that a scan cannot follow. A check that runs only in some branch does not count.

## CLI

```
breadth scan <path> [--collector code,infra] [-o flowgraph.json] [--config file] [--exclude glob]... [--no-external] [--llm]
breadth import-traces <otlp.json>... [--merge flowgraph.json] [-o out.json]
breadth serve [flowgraph.json] [--port 4321] [--host 127.0.0.1] [--no-open]
breadth diff [path] [--base ref] [--head ref] [-o diff.json] [--markdown pr.md] [--json] [--fail-on high|medium|low]
breadth diff before.json after.json
breadth watch [path] [--port 4321] [--traces otlp.json]... [-o flowgraph.json] [--llm]
breadth connect <agent>... [--write] [--port 4321] [--no-mcp] [--no-hooks]
breadth editor install [--editor code|cursor|windsurf|antigravity]
breadth mcp [path] [--port 4321]
breadth hook [--port 4321] [--agent name]
breadth llm [providers|check]
breadth insights <flowgraph.json> [--json] [--write] [--fail-on warning|critical] [--rules a,b] [--list]
breadth ontology draft [path] [-o breadth.ontology.json]
breadth ontology check [path] [-f file] [--include-drafts] [--fail-on high|medium|low] [--json]
breadth validate <flowgraph.json>
breadth collectors
```

- **`scan`** runs every collector that recognises the target, unless you pass `--collector`. Their outputs are validated, merged on stable ids, and written as one graph.
- **`import-traces`** reads OTLP JSON in any of these shapes:
  - `{"resourceSpans": …}`
  - Tempo `{"batches": …}`
  - an array of documents
  - line-delimited JSON

  With `--merge`, it links spans to static code (by `code.filepath`/`code.function`, `code.namespace` and `http.route`) before merging.
- **`serve`** only listens on `127.0.0.1` and re-reads the graph file on every request, so re-running `scan` and refreshing the page is enough. The Source tab reads snippets from the scanned directory, and only from inside it.

### Optional config

Everything works without configuration. A `breadth.config.json` in the scanned directory, or one passed with `--config`, can set:

```json
{
  "collectors": ["code", "infra"],
  "exclude": ["**/generated/", "legacy/"],
  "include": ["src/", "services/"],
  "settings": { "code": { "includeExternal": false, "skipTests": true } },
  "llm": { "provider": "none" }
}
```

### LLM features (off by default)

Nothing is sent anywhere unless you configure a provider. With one configured you get:

- **`scan --llm`**: one-sentence descriptions for the most connected functions and modules that have no docstring.
- **Explain**: a button in the node panel of `breadth serve` / `breadth watch` that explains what a node does and how it connects.
- **`watch --llm`**: a one-line narration of each change in the live feed (sends names and file paths, not source).

Remote providers are announced on the terminal before the first request. Pick one in `breadth.config.json`, with environment variables (`BREADTH_LLM_PROVIDER`, `BREADTH_LLM_MODEL`, `BREADTH_LLM_BASE_URL`), or with `--llm-provider`, `--llm-model` and `--llm-base-url`:

```jsonc
{ "llm": { "provider": "anthropic" } }                                   // Claude, uses ANTHROPIC_API_KEY
{ "llm": { "provider": "openai", "model": "gpt-4.1-mini" } }             // OPENAI_API_KEY
{ "llm": { "provider": "gemini", "model": "gemini-2.5-flash" } }         // GEMINI_API_KEY
{ "llm": { "provider": "ollama", "model": "qwen2.5-coder" } }            // local, nothing leaves the machine
{ "llm": { "provider": "openai-compatible", "baseUrl": "http://localhost:4000/v1", "model": "my-model",
           "apiKeyEnv": "GATEWAY_KEY", "headers": { "x-team": "$TEAM_ID" } } }   // LiteLLM, Azure, any gateway
```

Built-in presets: `anthropic`, `openai`, `gemini`, `ollama`, `openrouter`, `groq`, `together`, `mistral`, `deepseek`, `xai`, `fireworks`, `lmstudio`, `vllm`, `llamacpp` and `openai-compatible`. `breadth llm` lists them with the key each one reads, and `breadth llm check` sends a test prompt to the configured provider. Endpoints on `localhost` count as local and need no key.

## Using the canvas

### What this system does

The map opens on your system: its services and the databases, queues and outside APIs they use, wherever they sit in the folders. A repository without services opens on its main packages or folders.

The left sidebar lists **journeys**, the main things the system does. breadth finds the places where something outside starts the code, and follows each one to everything it touches. Pick one and it plays on the map, one sentence at a time:

> Gateway asks orders: create order → Payments runs a check: risk score → Payments calls api.stripe.com → Notifier picks up order-created

The sentences come from names in the code, without an LLM, so they are as clear as your names are. *Sometimes* marks a step inside a condition and *later* one that happens through a queue. Journeys are read from the code: they show what can happen, in the order it is written. To see what did happen, use [traces](#live-data-traces-and-traffic-from-running-systems).

![A checkout played step by step across the services](docs/img/hero-light.png)

| Starts at | Recognised from |
|---|---|
| A request | HTTP routes and gRPC methods that nothing inside the system calls |
| A message | Queues and topics that are only read here |
| A command | click, typer, argparse, commander, yargs, cobra, urfave/cli, picocli, or a `switch` on the command name |
| A schedule | Celery tasks, APScheduler, node-cron, cron for Go, NestJS `@Cron`, Spring `@Scheduled` |
| An agent | MCP tools, in Python and TypeScript |
| A button or form | React handlers such as `onClick={save}`, when they lead to another part of the system |

When none of these exist, functions that nothing calls are listed as a best guess. Commands and tools built in other ways are missed for now.

### Finding your way

| | |
|---|---|
| **Show** | One view at a time: System, Infrastructure, Delivery, Specs, or Everything. Single layers and connection kinds are under *Layers and connections* |
| Click a card | Everything it does not connect to fades, its lines get names, and the side panel opens: **Overview** (connections, metadata), **Inputs**, **Outputs** (ports, plus real values per run), **Source** (file and line or resource ref, code preview, open in VS Code) |
| Point at a line or card | Shows what flows (`POST /orders`, `INSERT orders`, `consume order-created`) and how often (`×4`), with `↻` inside a loop. There is one line between two cards, whatever flows along it. Faded lines are conditional |
| Double-click a card | Look inside it. Breadcrumbs at the top go back up; Backspace goes up one level |
| Dashed cards | Context: nodes outside the current level that connect to it |
| Search | Jumps to a node and switches to the view that shows it |
| Journey | Space plays and pauses, the arrow keys step, Esc closes it |
| Trace mode | Pick a run, then step or play. The active node glows, visited nodes and edges are highlighted, `×N` badges show how often a node ran. **Follow** drills into the active node automatically |

Big graphs stay readable:

- Tests are left out of the system view and of journeys.
- It never renders more than 150 nodes; the least connected nodes are grouped into one "N more" node.
- Edges between hidden nodes are folded into their visible ancestors.

Recursion shows as a self-loop. Shared state (module globals, caches) and datastores are their own nodes, with read and write edges.

## Insights

![The N+1 finding highlighted on the canvas](docs/img/insights.png)

When a graph is a graph, many problems stop hiding in code and become shapes. breadth runs a set of rules over any flowgraph. Each finding names the nodes, edges and (for runtime findings) the exact trace steps involved. Clicking it in the **Insights** tab opens the right level of the canvas, rings the nodes involved and dims everything else; runtime findings have a **Replay where it happens** button.

| Rule | Category | What it looks for | Needs traces? |
|---|---|---|---|
| `n-plus-one` | inefficiency | A datastore read inside a loop (directly or through callees), or the same query repeated in one request | no / yes |
| `repeated-work` | inefficiency | The same function called with identical input in one request | yes |
| `missed-parallelism` | inefficiency | Back-to-back sibling calls where neither uses the other's output | yes |
| `chatty-services` | inefficiency | Many calls between the same two services in one request | yes |
| `long-hop-chain` | inefficiency | A request crossing many services in sequence | yes |
| `dead-code` | redundancy | Functions nothing calls (entry points, framework hooks, callbacks and overrides excluded; public ones are low confidence) | no, traces add evidence |
| `duplicate-logic` | redundancy | Functions with identical or nearly identical syntax structure (names and literals ignored; MinHash over the tree) | no |
| `orphan-infra` | redundancy | Provisioned datastores and queues nothing reads, writes or sends traffic to | no |
| `internet-exposed` | risk | Firewall / security group rules that let any address reach a database, a remote shell, an admin port or anything that is not a load balancer | no |
| `public-data` | risk | Public S3 buckets (ACL or bucket policy), publicly accessible databases, GCS buckets shared with `allUsers`, public Azure containers | no |
| `unencrypted-storage` | risk | Databases, volumes and file systems without encryption at rest | no |
| `broad-iam` | risk | IAM roles allowed `*`, `service:*` on every resource, or `NotAction` | no |
| `ci-risk` | risk | `pull_request_target` jobs that check out the pull request's code (secrets exposed to anyone who opens a PR), `write-all` tokens, third-party actions pinned by tag instead of commit | no |
| `contract-gap` | risk | AsyncAPI contracts and code disagree: a declared consumer of a topic nothing publishes, a topic code publishes that no contract declares | no |
| `evidence-status` | risk | Requirements (OpenSpec, Spec Kit, Kiro) contradicted by run evidence, evidence recorded on behaviour that has since changed (stale), requirements nothing verifies, references that match nothing | no |
| `spec-lifecycle` | risk | Spec changes whose tasks are all ticked although code they name does not exist; complete OpenSpec changes not yet archived | no |
| `unexercised` | redundancy | Endpoints in code that got no traffic while their service did (needs `breadth pull` / `watch --live`) | live data |
| `iam-usage` | risk | Code that reads or writes an S3 bucket, DynamoDB table, SQS queue, SNS topic or Kinesis stream its IAM role does not allow (AccessDenied waiting to happen), and grants the code never uses | no |
| `race-risk` | risk | Shared state with several writers (module globals; databases written by several services) | no |
| `data-exposure` | risk | Personal or secret-looking fields (by name and value shape) sent to external APIs | yes |
| `contract-drift` | risk | Observed values whose type contradicts the declared parameter or return type | yes |
| `unhandled-errors` | risk | Errors that propagate all the way to the entry point; remote calls with no try/except or `.catch()` | yes / no |
| `static-runtime-mismatch` | risk | Calls seen at runtime that the code map does not contain (getattr, registries, DI) | yes |

Findings are **signals, not verdicts**. Rules see structure and flow, not the logic inside a function, and "dead" code might be called by a cron job, reflection or another repository you have not collected. Every finding carries a `confidence`.

```sh
breadth insights flowgraph.json                 # readable list
breadth insights flowgraph.json --json          # for tooling
breadth insights flowgraph.json --fail-on warning   # exit 1 in CI if any warning or critical finding
breadth insights --list                         # the rules
```

`scan` and `import-traces` store findings in the graph (`insights` in the schema; `--no-insights` to skip). The UI always re-runs the built-in rules on load and keeps findings other tools wrote into the file, so you can add your own rule engines. A rule is a plain object with `run(ctx, thresholds) => Insight[]` in [`insights/src/rules`](insights/src/rules); thresholds can be tuned per rule.

The shop demo is seeded with one realistic instance of each problem.

## How it fits together

```
schema/       flowgraph.schema.json, TypeScript types, validateGraph(), mergeGraphs()
insights/     rules over any flowgraph (pure TypeScript, runs in the CLI and the browser)
collectors/   core/ (interface, registry, file walker), code/, otel/, infra/
              browser.ts: the Node-free entry the in-browser repo scanner uses
              netflow/, messaging/, cicd/, org/   (stubs with a spec in their README)
cli/          the `breadth` command and the local server
ui/           React + React Flow (xyflow) + ELK
examples/     the shop demo
site/         the GitHub Pages landing page
```

### The graph format

Every collector produces the same JSON. The full contract is [`schema/flowgraph.schema.json`](schema/flowgraph.schema.json) (JSON Schema 2020-12).

```jsonc
{
  "version": "1.0",
  "nodes": [{
    "id": "code:fn:services/orders/app/main.py#create_order",   // stable across runs and collectors
    "name": "create_order",
    "kind": "function",        // function | module | service | datastore | queue | external_api |
                               // network_endpoint | infra_resource | pipeline | team | system | org
    "layer": "code",           // code | runtime | network | messaging | infra | delivery | org
    "parent": "code:file:services/orders/app/main.py",           // drives drill-down
    "aliases": ["py:services.orders.app.main.create_order"],      // other names for the same thing
    "inputs":  [{ "name": "req", "type": "OrderRequest" }],
    "outputs": [{ "name": "return", "type": "Order" }],
    "source":  { "file": "services/orders/app/main.py", "line": 14 },
    "metadata": { "language": "python" }
  }],
  "edges": [{
    "id": "call:a->b",
    "from": { "node": "a", "port": "return" }, "to": { "node": "b", "port": "req" },
    "kind": "call",            // call | data | network | event | read | write | deploy | depends_on
    "protocol": "http", "label": "POST /orders", "count": 3, "loop": false,
    "samples": [{ "value": { "input": {}, "output": {} } }]
  }],
  "executions": [{
    "id": "otel:4bf92f…", "name": "gateway: POST /checkout", "status": "ok",
    "steps": [{ "id": "s1", "node": "…", "parent": "s0", "via": "<edge id>", "input": {}, "output": {}, "start": 0, "end": 1.2, "status": "ok" }]
  }]
}
```

Conventions:

- `read` edges point from the datastore to the reader, and `write` edges from the writer to the datastore, so data always flows left to right.
- Times are epoch milliseconds.

**Merging** (`mergeGraphs`) is what lets layers meet. Nodes are unified when their ids or `aliases` collide; the first graph keeps its id, and later graphs fill in missing fields. Edges are re-pointed and deduped. The shared alias conventions are:

| Alias | Emitted by |
|---|---|
| `service:<name>` | code service directories (any dir with a manifest), Kubernetes workloads, OTel `service.name`, ECS/Lambda/Cloud Run resources, HTTP calls to bare host names |
| `datastore:<engine>` | code DB clients, OTel `db.system`, RDS/ElastiCache resources |
| `queue:<system>`, `topic:<name>` | code producers/consumers, OTel messaging spans, MSK/SQS/SNS |
| `route:<service>:<METHOD> <path>` | Express/Fastify/Flask/FastAPI/Nest routes, OTel server spans with `http.route` |
| `k8s:cluster` | Kubernetes manifests, EKS/GKE/AKS clusters |

## Collectors

| Name | Status | Reads |
|---|---|---|
| `code` | ✅ | Python, TypeScript, JavaScript, Go, Java (tree-sitter, WASM, no native build). Modules, classes, functions, params as inputs, return types as outputs, call edges (imports, re-exports, `self`/`this`, typed locals, attributes), loops, recursion, globals, DB/HTTP/queue clients, AWS SDK calls by resource, HTTP routes (FastAPI/Flask, Express/Nest, net/http/gin/chi/gorilla, Spring/JAX-RS). gRPC: one endpoint per rpc in your `.proto` files, linked to the Go, Python, Java or Node code that serves it and to the stubs that call it, so calls between services show up even without traces. Go packages and Java packages span their folder; Java fields injected through constructors and JPA repositories are followed. Generated files (`DO NOT EDIT`) are skipped |
| `otel` | ✅ | OTLP traces from files (JSON), pushed live (OTLP/HTTP protobuf or JSON to `watch` or `receive`) or pulled from Datadog, Tempo or Jaeger (`breadth pull`): services, endpoints, call edges with protocols, datastores, topics, external APIs, one replayable execution per trace |
| `infra` | ✅ | Terraform/OpenTofu configuration (`.tf`, `.tofu`, `.tf.json`, var files), `show -json` plans and state, and raw `.tfstate`; Kubernetes YAML (workloads, Services, Ingress, ConfigMaps/Secrets by key only, PVCs, NetworkPolicies). [More below](#terraform-and-opentofu) |
| `netflow` | stub | VPC flow logs, service mesh: [spec](collectors/src/netflow/README.md) |
| `messaging` | ✅ | AsyncAPI 2.x and 3.x contracts: which application sends to and receives from which topic, with which message; merges with the code's topics and services. Broker admin APIs are [planned](collectors/src/messaging/README.md) |
| `cicd` | ✅ | GitHub Actions and GitLab CI: workflows, jobs, `needs`, triggers and watched paths, images built, secrets by name, and what jobs deploy (kubectl, helm, `terraform apply`, Lambda, ECS, Cloud Run, Argo CD), matched with the services and Terraform roots of the other layers. CircleCI and Argo CD manifests are [planned](collectors/src/cicd/README.md) |
| `resilience` | ✅ | Specs (OpenSpec, Spec Kit, Kiro: requirements, scenarios with measurable criteria, tasks), run records in `.breadth/runs`, the source snapshot. See [From requirement to evidence](#from-requirement-to-evidence) |
| `org` | stub | CODEOWNERS, Backstage: [spec](collectors/src/org/README.md) |

### Terraform and OpenTofu

The `infra` collector reads `.tf` source with its own HCL parser. It needs no `terraform init`, no providers and no credentials, and it also runs in the browser.

- **Root modules.** Every folder of `.tf` files that no other folder calls as a module is a root (`envs/prod`, `envs/staging`). Their node ids carry the folder: `tf:envs/prod/aws_db_instance.main`. Local modules (`source = "./modules/db"`) are followed, with their inputs wired through. Registry and git modules become a module node without contents.
- **Values.** Literals, variable defaults, `terraform.tfvars` / `*.auto.tfvars`, locals, string templates, conditionals, `for` expressions and the common functions are evaluated, so `"${local.name}-orders"` shows up as `shop-orders`. Whatever only an apply knows (ids, ARNs, values from `-var-file`) stays unknown. Resources with `count = 0` or an empty `for_each` are left out.
- **Edges.** References between resources, including through module outputs, become `depends_on` edges. Load balancer listeners and target groups become traffic. Security group rules, `aws_vpc_security_group_ingress_rule`, GCP firewalls (by target tag) and Azure network security groups become `network` edges between the workloads behind them, or from the `Internet` node.
- **IAM.** Role policies (inline, attached, `aws_iam_policy_document`, `jsonencode`, and AWS managed policies such as `AdministratorAccess`) become `read`, `write` or `event` edges. They run from the workload that assumes the role: a Lambda function, an ECS service (its task role, not the execution role), an EC2 instance through its instance profile, or a Kubernetes Deployment through EKS Pod Identity or IRSA when its manifests are scanned too.
- **Security posture.** Public stores (S3 ACLs and bucket policies, unless a public access block overrides them; `publicly_accessible` databases; GCS `allUsers`; public Azure containers) and storage without encryption at rest are marked on the node. The `internet-exposed`, `public-data`, `unencrypted-storage` and `broad-iam` [insights](#insights) report them.
- **Plans.** With a `terraform show -json` plan, each resource is marked with what applying does to it (`create`, `update`, `replace`, `delete`, and the attributes that force a replacement).

- **Instances.** A resource with a known `count` or `for_each` (up to 25 instances) becomes one node per instance, `aws_sqs_queue.jobs["emails"]`, with its own name. `dynamic` blocks expand the same way. When the keys are only known at apply time, one node stands for all of them.
- **JSON syntax.** `.tf.json` and `.tfvars.json` are read like native syntax.

- **Code to infrastructure.** AWS SDK calls in code (boto3, AWS SDK for JavaScript v2 and v3, Go v2, Java v2) that name their resource, such as `s3.put_object(Bucket=...)`, `new PutObjectCommand({ Bucket })`, `s3.putObject(PutObjectRequest.builder().bucket(BUCKET)...)` (or the `b -> b.bucket(...)` form, or a request built into a variable first), or `table.query(...)` on a `dynamodb.Table("orders")` or Java enhanced-client `table("orders", ...)`, are matched with the Terraform resource. The name can be a literal, a constant or an environment variable. Environment variables are resolved through the service's Kubernetes Deployment (values and ConfigMaps), Lambda `environment` or ECS container definitions, including Terraform references such as `BUCKET = aws_s3_bucket.receipts.bucket`. The code's reads and writes then land on the Terraform node, so a PR comment says `store_receipt now writes to shop-refund-receipts (s3:PutObject)` and the `iam-usage` insight can check them against IAM.

Two settings in `breadth.config.json` cover what a CLI flag would otherwise pass:

```json
{
  "settings": {
    "infra": {
      "varFiles": { "envs/prod": ["prod.tfvars"], "envs/staging": ["staging.tfvars"] },
      "primaryRoot": "envs/prod"
    }
  }
}
```

`varFiles` are the `-var-file` files of each root module (or a list tried in every root). `primaryRoot` is the environment matched with the code and Kubernetes layers by name. With several environments, only one of them can be "the postgresql the code writes to", or every environment's database would merge into one node. By default that is a root named `prod`, `production` or `live`, or the only root.

## Write a collector

A collector is an object with a name and two functions. It reads something and returns a flowgraph.

```ts
// collectors/src/compose/index.ts
import { promises as fs } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { edgeId, SCHEMA_VERSION, type FlowGraph, type FlowNode, type FlowEdge } from "@breadth/schema";
import type { Collector } from "../core/types.js";

export const composeCollector: Collector = {
  name: "compose",
  description: "docker-compose services and their links",
  implemented: true,

  // Cheap check so `breadth scan` can pick this collector with zero config.
  async detect(target) {
    return fs.access(path.join(target, "docker-compose.yml")).then(() => true, () => false);
  },

  async collect(target) {
    const doc = parse(await fs.readFile(path.join(target, "docker-compose.yml"), "utf8"));
    const nodes: FlowNode[] = [];
    const edges: FlowEdge[] = [];
    for (const [name, svc] of Object.entries<any>(doc.services ?? {})) {
      nodes.push({
        id: `compose:${name}`,               // stable and namespaced
        name,
        kind: "service",
        layer: "infra",
        aliases: [`service:${name}`],        // merges with the code dir and OTel service of the same name
        metadata: { image: svc.image },
      });
      for (const dep of svc.depends_on ?? []) {
        const from = { node: `compose:${name}` };
        const to = { node: `compose:${dep}` };
        edges.push({ id: edgeId("depends_on", from, to), from, to, kind: "depends_on" });
      }
    }
    return { version: SCHEMA_VERSION, nodes, edges, sources: [{ collector: "compose", target }] } satisfies FlowGraph;
  },
};
```

Then register it in [`collectors/src/core/registry.ts`](collectors/src/core/registry.ts). That's all: the CLI validates its output against the schema, merges it with the other collectors, and the UI renders it.

Guidelines:

- **Stable ids**: derive them from names and paths, never from counters or timestamps. Prefix them with a namespace (`compose:`, `tf:`, `k8s:`).
- **Use `aliases`** for cross-layer identity (see the table above) instead of reusing another collector's ids.
- **Use `parent`** for real containment only. It is what drill-down follows.
- **Aggregate**: one edge per (from, to, kind), with `count`, rather than one edge per occurrence.
- **Never copy secrets or large payloads.** Keep samples small and truncated.
- **Add a test** that runs `validateGraph` on your output; see [`collectors/src/infra/infra.test.ts`](collectors/src/infra/infra.test.ts).

## Screenshots

The images in `docs/img` and `site/assets` are generated, not hand-made:

```sh
npm run build && npm run demo:build
npm i -D playwright && npx playwright install chromium   # once; not a project dependency
npm run screenshots          # serves the shop demo and writes every image, in both folders
```

To capture your own graph, serve it and pass the URL: `node scripts/screenshots.mjs http://127.0.0.1:4321/`. You can also take a screenshot in the browser: the toolbar's fit-view button and the theme toggle give clean framing in both themes.

## Scanning a repository in the browser

`app/?repo=owner/repo` (or the box on the landing page) scans a public GitHub repository without a server:

1. One GitHub API request lists the files (`git/trees/HEAD?recursive=1`). Anonymous requests are limited to 60 per hour per visitor.
2. Python, TypeScript, JavaScript, Go, Java and Terraform files are downloaded from `raw.githubusercontent.com` (not counted against that limit). Repositories with more than 1,200 code files are sampled, application code first, with a notice.
3. A Web Worker parses them with tree-sitter (WebAssembly) and the Terraform reader, builds the graph and runs the insights.
4. The Source tab shows the lines straight from GitHub, with a link to the file.

`owner/repo`, GitHub URLs, `.git` URLs and `/tree/<branch>/<path>` (to scan a sub-folder) all work. Private repositories, traces, plans and Kubernetes manifests need the CLI.

## Publishing the site

`.github/workflows/pages.yml` builds the landing page (`site/`) and the canvas with the demo graphs (`/app/`), and deploys them to GitHub Pages on every push to `main`.

To turn it on:

1. Go to **Settings → Pages**.
2. Under **Build and deployment**, set **Source** to **GitHub Actions**.

To build it locally: `npm run build && npm run demo:build && npm run pages`, then serve `site-dist/`.

## Development

```sh
npm install
npm test             # vitest: schema, collectors, view model
npm run typecheck
npm run breadth -- scan examples/shop -o /tmp/shop.json   # run the CLI from source (tsx)
npm run dev -w ui    # UI dev server; put a flowgraph.json in ui/public/ to load it
```

## License

MIT
