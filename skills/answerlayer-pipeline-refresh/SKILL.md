---
name: answerlayer-pipeline-refresh
description: Add new source data to an existing AnswerLayer dataset by running its promoted API pipeline revision. Use for one-time or event-driven dataset refreshes, targeted dataset runs, safe run recovery, or verifying publication and metadata synchronization. Do not use to design a new pipeline package, change extraction logic or schemas, or insert arbitrary rows directly.
---

# AnswerLayer Pipeline Refresh

Refresh an existing dataset by running its already-promoted API pipeline
revision. In this workflow, "add new data" means extracting the current source
state and publishing the pipeline's governed output; it is not an arbitrary
row-insert command.

## Guardrails

- Read freely, but get explicit confirmation immediately before starting,
  retrying, or cancelling a production run.
- Do not enable a disabled pipeline, promote or roll back a revision, change a
  schedule, or modify package configuration unless the user separately asks.
- Never place source credentials, API tokens, certificates, or CA material in
  a package, revision configuration, command output, or chat.
- Stop if the requested dataset is absent from the active revision's resolved
  catalogue. A pipeline developer must update, validate, and promote a package
  revision when extraction logic or schema changes.

## 1. Resolve and authenticate the CLI

Use the first installed command:

```bash
if command -v answerlayer.js >/dev/null; then
  echo answerlayer.js
elif command -v answerlayer >/dev/null; then
  echo answerlayer
else
  echo "npx -y @answerlayer/cli"
fi
```

Reuse that command as `AL`. Verify authentication without printing the key:

```bash
AL auth me --json
```

The API key needs `api_pipeline:read` to inspect pipelines and runs and
`api_pipeline:execute` to start or control a run. A `--wait` workflow needs both.

## 2. Identify the existing pipeline and scope

Inspect before changing state:

```bash
AL pipelines list --json
AL pipelines get <pipeline-id> --json
AL pipelines revisions get <pipeline-id> <active-revision-id> --json
AL pipelines runs list <pipeline-id> --json
```

Confirm the installation base URL, pipeline ID and name, active revision,
pipeline status, exact requested dataset identifiers, and upstream source event
or release. If another run is active, inspect it instead of starting a second
one.

Omitting `--dataset` refreshes every dataset selected by the active package.
Use repeated `--dataset <identifier>` options for a targeted refresh. Dataset
scope is fail-closed: an unknown identifier must fail rather than silently run
a different dataset.

## 3. Prepare a safe run

Derive a stable idempotency key from the upstream event, release, or version,
for example `remplan-community-release-42`. Reuse exactly the same key after a
timeout or lost response. Use a new key only for a genuinely new source event.

Immediately before execution, show the user:

- AnswerLayer base URL;
- pipeline name, ID, and active revision;
- all datasets or the exact targeted dataset list; and
- the proposed idempotency key.

Get explicit confirmation, then run either the full refresh:

```bash
AL pipelines runs start <pipeline-id> \
  --idempotency-key <source-event-id> \
  --wait \
  --json
```

or the targeted refresh:

```bash
AL pipelines runs start <pipeline-id> \
  --dataset <dataset-identifier> \
  --idempotency-key <source-event-id> \
  --wait \
  --json
```

Capture the returned run ID. If starting or polling returns a transient server
error, do not create a replacement run. Inspect the captured run, or repeat the
start request with the same idempotency key:

```bash
AL pipelines runs get <pipeline-id> <run-id> --json
```

A `409` can mean a run is already active, the pipeline is disabled or archived,
or no active revision exists. Report the state and stop; do not repair it
without separate authorization.

## 4. Verify publication and metadata

Verify the terminal run response, including:

- `status` and active stage;
- `revision_id`, requested scope, and `resolved_scope`;
- completed and failed work;
- row and byte totals; and
- output locations and redacted failure evidence.

Publication and metadata synchronization are separate. `--wait` waits for the
publish run. Also inspect `metadata_sync_status`. For unchanged table schemas,
publication success is normally the completion signal. If tables or columns
changed, wait for `metadata_sync_status: succeeded` before claiming the new
schema is discoverable through inquiry.

If publication succeeded but metadata synchronization failed, report that the
data is durable and only discovery is delayed. Ask before retrying metadata
synchronization through the API or AnswerLayer UI; do not rerun extraction.

## 5. Recover a failed publish run

Summarize completed and failed work and the redacted error. After explicit
confirmation, retry the terminal run with a new retry-specific idempotency key:

```bash
AL pipelines runs retry <pipeline-id> <run-id> \
  --idempotency-key <source-event-id>-retry-1 \
  --wait \
  --json
```

The retry preserves the original revision and dataset scope and resumes from
its durable checkpoint, skipping outputs already published by that run.
