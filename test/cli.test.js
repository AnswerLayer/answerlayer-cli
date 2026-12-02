import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough, Readable, Writable } from "node:stream";
import test from "node:test";
import { main } from "../src/cli.js";

test("configure writes base URL and API key to the configured path", async () => {
  const configPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "al-cli-")), "config.json");
  const output = captureStream();

  await main([
    "configure",
    "--base-url",
    "https://answerlayer.example",
    "--api-key",
    "al_live_test",
  ], {
    env: { ANSWERLAYER_CONFIG: configPath },
    stdin: readableStdin(),
    stdout: output,
    stderr: captureStream(),
  });

  assert.deepEqual(JSON.parse(fs.readFileSync(configPath, "utf8")), {
    baseUrl: "https://answerlayer.example",
    apiKey: "al_live_test",
  });
  assert.match(output.text(), /Saved AnswerLayer config/);
});

test("skills install copies the bundled AnswerLayer skill without credentials", async () => {
  const target = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "al-cli-skill-")), "answerlayer");
  const output = captureStream();

  await main(["skills", "install", "--path", target], {
    env: {},
    stdin: readableStdin(),
    stdout: output,
    stderr: captureStream(),
  });

  assert.ok(fs.existsSync(path.join(target, "SKILL.md")));
  assert.match(fs.readFileSync(path.join(target, "SKILL.md"), "utf8"), /Local stack workflow/);
  assert.match(output.text(), /Installed AnswerLayer skill/);
});

test("skills install requires --force to replace an existing skill", async () => {
  const target = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "al-cli-skill-")), "answerlayer");
  fs.mkdirSync(target);

  await assert.rejects(
    main(["skills", "install", "--path", target], {
      env: {},
      stdin: readableStdin(),
      stdout: captureStream(),
      stderr: captureStream(),
    }),
    /rerun with --force/,
  );
});

test("skills install pipeline-refresh copies the focused pipeline skill", async () => {
  const target = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "al-cli-skill-")),
    "answerlayer-pipeline-refresh",
  );
  const output = captureStream();

  await main(["skills", "install", "pipeline-refresh", "--path", target], {
    env: {},
    stdin: readableStdin(),
    stdout: output,
    stderr: captureStream(),
  });

  const skill = fs.readFileSync(path.join(target, "SKILL.md"), "utf8");
  assert.match(skill, /existing dataset/i);
  assert.match(skill, /idempotency/i);
  assert.doesNotMatch(skill, /al_live_/);
  assert.match(output.text(), /Installed AnswerLayer pipeline refresh skill/);
});

test("skills install rejects unknown skill names", async () => {
  await assert.rejects(
    main(["skills", "install", "unknown"], {
      env: {},
      stdin: readableStdin(),
      stdout: captureStream(),
      stderr: captureStream(),
    }),
    /Choose `answerlayer` \(default\) or `pipeline-refresh`/,
  );
});

test("init verifies an API key before saving the configuration", async () => {
  const originalFetch = globalThis.fetch;
  const configPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "al-cli-init-")), "config.json");
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/auth/me");
    assert.equal(init.method, "GET");
    assert.equal(init.headers["X-API-Key"], "al_live_test");
    return new Response(JSON.stringify({ email: "user@example.com" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "init",
      "--base-url",
      "https://answerlayer.example",
      "--api-key",
      "al_live_test",
    ], {
      env: { ANSWERLAYER_CONFIG: configPath },
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(fs.readFileSync(configPath, "utf8")), {
    baseUrl: "https://answerlayer.example",
    apiKey: "al_live_test",
  });
  assert.match(output.text(), /Verified API key/);
  assert.match(output.text(), /answerlayer connections list/);
});

test("init leaves an existing configuration untouched when key verification fails", async () => {
  const originalFetch = globalThis.fetch;
  const configPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "al-cli-init-")), "config.json");
  const originalConfig = { baseUrl: "https://working.example", apiKey: "al_live_working" };
  fs.writeFileSync(configPath, `${JSON.stringify(originalConfig)}\n`);

  globalThis.fetch = async () => new Response(JSON.stringify({ detail: "Invalid API key" }), {
    status: 401,
    headers: { "content-type": "application/json" },
  });

  try {
    await assert.rejects(
      main(["init", "--api-key", "al_live_bad"], {
        env: { ANSWERLAYER_CONFIG: configPath },
        stdin: readableStdin(),
        stdout: captureStream(),
        stderr: captureStream(),
      }),
      /Invalid API key/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(fs.readFileSync(configPath, "utf8")), originalConfig);
});

test("init requires an explicit API key instead of reusing saved credentials", async () => {
  const configPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "al-cli-init-")), "config.json");
  const originalConfig = { baseUrl: "https://working.example", apiKey: "al_live_working" };
  fs.writeFileSync(configPath, `${JSON.stringify(originalConfig)}\n`);

  await assert.rejects(
    main(["init"], {
      env: { ANSWERLAYER_CONFIG: configPath },
      stdin: readableStdin(),
      stdout: captureStream(),
      stderr: captureStream(),
    }),
    /requires an explicit --api-key/,
  );

  assert.deepEqual(JSON.parse(fs.readFileSync(configPath, "utf8")), originalConfig);
});

test("local init pulls the public image and pins its digest without Git or provider credentials", async () => {
  const fixture = localFixture();

  await main(["local", "init"], fixture.io);

  const state = JSON.parse(fs.readFileSync(path.join(fixture.runtimeDir, "state.json"), "utf8"));
  assert.equal(state.requestedImage, "public.ecr.aws/s8d9x7y7/answerlayer:1.20.3");
  assert.equal(state.port, 8172);
  assert.equal(state.resolvedImage, fixture.resolvedImage);
  assert.equal(fs.statSync(path.join(fixture.runtimeDir, "runtime.env")).mode & 0o777, 0o600);
  assert.match(fs.readFileSync(path.join(fixture.runtimeDir, "runtime.env"), "utf8"), new RegExp(`ANSWERLAYER_IMAGE=${fixture.resolvedImage}`));
  assert.match(fs.readFileSync(path.join(fixture.runtimeDir, "compose.yaml"), "utf8"), /service_completed_successfully/);
  assert.match(fs.readFileSync(path.join(fixture.runtimeDir, "compose.yaml"), "utf8"), /ANSWERLAYER_PORT:-8172}:8000/);
  assert.equal(fixture.commands.some(([command]) => command === "git" || command === "make"), false);
  assert.match(fixture.output.text(), /Local AnswerLayer is initialized/);
});

test("local start reuses initialized state, starts the image stack, and configures local credentials", async () => {
  const fixture = localFixture();
  await main(["local", "init"], fixture.io);
  fixture.commands.length = 0;

  await main(["local", "start"], fixture.io);

  assert.equal(fixture.commands.some(([, args]) => args[0] === "pull"), false);
  assert.equal(fixture.commands.some(([, args]) => args.includes("up") && args.includes("--wait")), true);
  assert.equal(fixture.commands.some(([, args]) => args.includes("app.scripts.bootstrap_local")), true);
  const seedCommand = fixture.commands.find(([, args]) => args.includes("psql"));
  assert.ok(seedCommand);
  assert.match(seedCommand[2].input, /CREATE DATABASE answerlayer_demo/);
  assert.match(seedCommand[2].input, /GRANT SELECT ON ALL TABLES IN SCHEMA demo/);
  const runtimeEnvironment = fs.readFileSync(path.join(fixture.runtimeDir, "runtime.env"), "utf8");
  const demoPassword = runtimeEnvironment.match(/ANSWERLAYER_DEMO_PASSWORD=(.+)/)[1];
  assert.equal(seedCommand[1].join(" ").includes(demoPassword), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(fixture.configPath, "utf8")), {
    baseUrl: "http://127.0.0.1:8172",
    apiKey: "al_local_secret",
  });
  assert.doesNotMatch(fixture.output.text(), /al_local_secret/);
  assert.doesNotMatch(fixture.output.text(), new RegExp(demoPassword));
  assert.doesNotMatch(fs.readFileSync(path.join(fixture.runtimeDir, "state.json"), "utf8"), new RegExp(demoPassword));
  assert.match(fixture.output.text(), /Local AnswerLayer is ready/);
  assert.match(fixture.output.text(), /Demo: ready \(retail-v1\)/);
  assert.match(fixture.output.text(), /11 completed orders, \$12200\.00 revenue/);
  assert.match(fixture.output.text(), /saved-queries execute demo-saved-query-id/);
});

test("local demo bootstrap is API-backed and idempotent", async () => {
  const fixture = localFixture();
  await main(["local", "start"], fixture.io);
  const createCounts = countDemoCreateRequests(fixture.apiRequests);

  fixture.psOutput = JSON.stringify({ Service: "answerlayer", State: "running", Health: "healthy", ExitCode: 0 });
  fixture.output.clear();
  await main(["local", "demo", "--json"], fixture.io);

  const result = JSON.parse(fixture.output.text());
  assert.equal(result.status, "ready");
  assert.equal(result.version, "retail-v1");
  assert.equal(result.validation.completedOrderCount, 11);
  assert.equal(result.validation.totalRevenue, "12200.00");
  assert.deepEqual(countDemoCreateRequests(fixture.apiRequests), createCounts);
});

test("local demo JSON stays machine-readable when credentials must be recreated", async () => {
  const fixture = localFixture();
  await main(["local", "start"], fixture.io);
  fs.writeFileSync(fixture.configPath, "{}\n");

  fixture.psOutput = JSON.stringify({ Service: "answerlayer", State: "running", Health: "healthy", ExitCode: 0 });
  fixture.output.clear();
  await main(["local", "demo", "--json"], fixture.io);

  const result = JSON.parse(fixture.output.text());
  assert.equal(result.status, "ready");
  assert.equal(fixture.commands.filter(([, args]) => args.includes("app.scripts.bootstrap_local")).length, 2);
});

test("local demo seed failures do not persist a ready demo state", async () => {
  const fixture = localFixture({ seedError: "permission denied for database answerlayer_demo" });

  await assert.rejects(
    main(["local", "start"], fixture.io),
    /permission denied for database answerlayer_demo/,
  );

  const state = JSON.parse(fs.readFileSync(path.join(fixture.runtimeDir, "state.json"), "utf8"));
  assert.equal(state.demo, undefined);
  assert.notEqual(state.lastStatus, "ready");
});

test("local reinitialization and failed restarts preserve installed demo state", async () => {
  const fixture = localFixture();
  await main(["local", "start"], fixture.io);
  const installed = JSON.parse(fs.readFileSync(path.join(fixture.runtimeDir, "state.json"), "utf8")).demo;
  fixture.psOutput = JSON.stringify({ Service: "answerlayer", State: "running", Health: "healthy", ExitCode: 0 });
  fixture.seedError = "temporary demo seed failure";

  await assert.rejects(main(["local", "start"], fixture.io), /temporary demo seed failure/);

  const state = JSON.parse(fs.readFileSync(path.join(fixture.runtimeDir, "state.json"), "utf8"));
  assert.deepEqual(state.demo, installed);
});

test("local demo rejects a same-named connection to a different database", async () => {
  const fixture = localFixture();
  fixture.demoApi.connections.push({
    id: "colliding-connection-id",
    name: "AnswerLayer Demo",
    db_type: "postgresql",
    config: {
      pg_host: "production.example",
      pg_port: 5432,
      db_name: "production",
      pg_username: "production_reader",
    },
  });

  await assert.rejects(
    main(["local", "start"], fixture.io),
    /already used by a different PostgreSQL database/,
  );
  assert.equal(fixture.apiRequests.some(request => request.pathname.startsWith("/api/v1/semantic/")), false);
});

test("local start can explicitly skip demo installation", async () => {
  const fixture = localFixture();
  await main(["local", "start", "--no-demo"], fixture.io);

  assert.equal(fixture.commands.some(([, args]) => args.includes("psql")), false);
  assert.equal(fixture.apiRequests.some(request => request.pathname === "/api/v1/connections/"), false);
  assert.match(fixture.output.text(), /Demo: skipped/);
  const state = JSON.parse(fs.readFileSync(path.join(fixture.runtimeDir, "state.json"), "utf8"));
  assert.equal(state.demo.status, "skipped");
});

test("local up is an image-based spelling of local start", async () => {
  const fixture = localFixture();
  await main(["local", "up"], fixture.io);
  assert.equal(fixture.commands.some(([command]) => command === "git"), false);
  assert.equal(fixture.commands.some(([, args]) => args[0] === "pull"), true);
  assert.equal(fixture.commands.some(([, args]) => args.includes("up") && args.includes("--wait")), true);
});

test("local status distinguishes migration and exposes the pinned image", async () => {
  const fixture = localFixture();
  await main(["local", "init"], fixture.io);
  fixture.psOutput = JSON.stringify({ Service: "migrate", State: "running", Health: "", ExitCode: 0 });
  fixture.output.clear();

  await main(["local", "status", "--json"], fixture.io);

  const status = JSON.parse(fixture.output.text());
  assert.equal(status.status, "migrating");
  assert.equal(status.resolvedImage, fixture.resolvedImage);
});

test("local status shows demo installation state to humans", async () => {
  const fixture = localFixture();
  await main(["local", "start"], fixture.io);
  fixture.psOutput = JSON.stringify({ Service: "answerlayer", State: "running", Health: "healthy", ExitCode: 0 });
  fixture.output.clear();

  await main(["local", "status"], fixture.io);

  assert.match(fixture.output.text(), /Demo: ready \(retail-v1\)/);
});

test("local provider set hides interactive input and verifies inside the runtime", async () => {
  const fixture = localFixture();
  await main(["local", "start"], fixture.io);
  fixture.psOutput = JSON.stringify({ Service: "answerlayer", State: "running", Health: "healthy", ExitCode: 0 });
  fixture.output.clear();

  const input = new PassThrough();
  const rawModes = [];
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = value => {
    rawModes.push(value);
    input.isRaw = value;
    return input;
  };
  fixture.io.stdin = input;
  const secret = "sk-ant-test-interactive-secret";
  const setting = main(["local", "provider", "set", "anthropic"], fixture.io);
  setImmediate(() => input.write(`${secret}\n`));
  await setting;

  assert.deepEqual(rawModes, [true, false]);
  assert.doesNotMatch(fixture.output.text(), new RegExp(secret));
  assert.doesNotMatch(fixture.errorOutput.text(), new RegExp(secret));
  assert.match(fixture.output.text(), /configured and verified/);
  assert.match(fs.readFileSync(path.join(fixture.runtimeDir, "runtime.env"), "utf8"), new RegExp(secret));
  assert.doesNotMatch(fs.readFileSync(path.join(fixture.runtimeDir, "state.json"), "utf8"), new RegExp(secret));
  const providerCommands = fixture.commands.filter(([, args]) => args.includes("answerlayer"));
  assert.equal(providerCommands.some(([, args]) => args.includes("--force-recreate")), true);
  assert.equal(providerCommands.some(([, args]) => args.some(value => String(value).includes(secret))), false);
});

test("local provider hidden input restores terminal mode when the stream terminates", async () => {
  for (const event of ["end", "close", "error"]) {
    const fixture = localFixture();
    await main(["local", "start"], fixture.io);
    fixture.psOutput = JSON.stringify({ Service: "answerlayer", State: "running", Health: "healthy", ExitCode: 0 });
    const input = new PassThrough();
    const rawModes = [];
    input.isTTY = true;
    input.isRaw = false;
    input.setRawMode = value => {
      rawModes.push(value);
      input.isRaw = value;
      return input;
    };
    fixture.io.stdin = input;

    const setting = main(["local", "provider", "set", "anthropic"], fixture.io);
    setImmediate(() => {
      if (event === "end") input.end();
      else if (event === "close") input.emit("close");
      else input.emit("error", new Error("terminal disconnected"));
    });

    await assert.rejects(setting, /before submission/);
    assert.deepEqual(rawModes, [true, false], `terminal mode should be restored after ${event}`);
  }
});

test("local provider set supports a permission-restricted credential file", async () => {
  const fixture = localFixture();
  await main(["local", "start"], fixture.io);
  fixture.psOutput = JSON.stringify({ Service: "answerlayer", State: "running", Health: "healthy", ExitCode: 0 });
  const secretPath = path.join(fixture.tempDir, "anthropic.key");
  const secret = "sk-ant-test-file-secret";
  fs.writeFileSync(secretPath, `${secret}\n`, { mode: 0o600 });
  fixture.output.clear();

  fixture.io.env.ANSWERLAYER_PROVIDER_KEY_FILE = secretPath;
  await main(["local", "provider", "set", "anthropic", "--json"], fixture.io);

  const result = JSON.parse(fixture.output.text());
  assert.deepEqual(result, {
    provider: "anthropic",
    configured: true,
    status: "verified",
    runtimeStatus: "ready",
  });
  assert.doesNotMatch(fixture.output.text(), new RegExp(secret));
});

test("local provider set rejects broadly readable credential files", async () => {
  const fixture = localFixture();
  await main(["local", "start"], fixture.io);
  fixture.psOutput = JSON.stringify({ Service: "answerlayer", State: "running", Health: "healthy", ExitCode: 0 });
  const secretPath = path.join(fixture.tempDir, "anthropic.key");
  fs.writeFileSync(secretPath, "sk-ant-test-public-secret\n", { mode: 0o644 });

  await assert.rejects(
    main(["local", "provider", "set", "anthropic", "--from-file", secretPath], fixture.io),
    /permissions are too broad/,
  );
  assert.doesNotMatch(fs.readFileSync(path.join(fixture.runtimeDir, "runtime.env"), "utf8"), /sk-ant-test-public-secret/);
});

test("local provider set rejects secrets in command arguments", async () => {
  const fixture = localFixture();
  await main(["local", "start"], fixture.io);
  fixture.psOutput = JSON.stringify({ Service: "answerlayer", State: "running", Health: "healthy", ExitCode: 0 });

  await assert.rejects(
    main(["local", "provider", "set", "anthropic", "--api-key", "sk-ant-test-argument-secret"], fixture.io),
    /not accepted in command arguments/,
  );
  assert.doesNotMatch(fs.readFileSync(path.join(fixture.runtimeDir, "runtime.env"), "utf8"), /sk-ant-test-argument-secret/);
});

test("local provider status reports verification failure without secret material", async () => {
  const fixture = localFixture();
  await main(["local", "start"], fixture.io);
  fixture.psOutput = JSON.stringify({ Service: "answerlayer", State: "running", Health: "healthy", ExitCode: 0 });
  const secretPath = path.join(fixture.tempDir, "anthropic.key");
  const secret = "sk-ant-test-status-secret";
  fs.writeFileSync(secretPath, `${secret}\n`, { mode: 0o600 });
  await main(["local", "provider", "set", "anthropic", "--from-file", secretPath], fixture.io);
  fixture.providerValidation = { verified: false, error: "AuthenticationError" };
  fixture.output.clear();

  await main(["local", "provider", "status", "anthropic", "--json"], fixture.io);

  const result = JSON.parse(fixture.output.text());
  assert.equal(result.configured, true);
  assert.equal(result.status, "verification-failed");
  assert.equal(result.errorCode, "AuthenticationError");
  assert.doesNotMatch(fixture.output.text(), new RegExp(secret));

  fixture.providerValidation = { verified: true };
  fixture.output.clear();
  await main(["local", "status", "--json"], fixture.io);
  const localStatus = JSON.parse(fixture.output.text());
  assert.deepEqual(localStatus.providers, { anthropic: { configured: true } });
  assert.doesNotMatch(fixture.output.text(), new RegExp(secret));
});

test("local provider verification has a bounded timeout", async () => {
  const fixture = localFixture();
  await main(["local", "start"], fixture.io);
  fixture.psOutput = JSON.stringify({ Service: "answerlayer", State: "running", Health: "healthy", ExitCode: 0 });
  const secretPath = path.join(fixture.tempDir, "anthropic.key");
  fs.writeFileSync(secretPath, "sk-ant-test-timeout-secret\n", { mode: 0o600 });
  await main(["local", "provider", "set", "anthropic", "--from-file", secretPath], fixture.io);
  fixture.providerTimeout = true;
  fixture.output.clear();

  await main(["local", "provider", "status", "anthropic", "--json"], fixture.io);

  const result = JSON.parse(fixture.output.text());
  assert.equal(result.status, "verification-failed");
  assert.equal(result.errorCode, "anthropic-verification-timeout");
  const validation = fixture.commands.at(-1);
  assert.equal(validation[2].timeout, 15_000);
});

test("local provider rotation restores the previous credential when verification fails", async () => {
  const fixture = localFixture();
  await main(["local", "start"], fixture.io);
  fixture.psOutput = JSON.stringify({ Service: "answerlayer", State: "running", Health: "healthy", ExitCode: 0 });
  const firstPath = path.join(fixture.tempDir, "anthropic-first.key");
  const nextPath = path.join(fixture.tempDir, "anthropic-next.key");
  const firstSecret = "sk-ant-test-working-secret";
  const nextSecret = "sk-ant-test-invalid-secret";
  fs.writeFileSync(firstPath, `${firstSecret}\n`, { mode: 0o600 });
  fs.writeFileSync(nextPath, `${nextSecret}\n`, { mode: 0o600 });
  await main(["local", "provider", "set", "anthropic", "--from-file", firstPath], fixture.io);
  fixture.providerValidation = { verified: false, error: "AuthenticationError" };
  fixture.output.clear();

  await assert.rejects(
    main(["local", "provider", "rotate", "anthropic", "--from-file", nextPath], fixture.io),
    /previous configuration was restored/,
  );

  const environment = fs.readFileSync(path.join(fixture.runtimeDir, "runtime.env"), "utf8");
  assert.match(environment, new RegExp(firstSecret));
  assert.doesNotMatch(environment, new RegExp(nextSecret));
  assert.doesNotMatch(fixture.output.text(), new RegExp(nextSecret));
});

test("local provider removal is explicit and preserves the database volume", async () => {
  const fixture = localFixture();
  await main(["local", "start"], fixture.io);
  fixture.psOutput = JSON.stringify({ Service: "answerlayer", State: "running", Health: "healthy", ExitCode: 0 });
  const secretPath = path.join(fixture.tempDir, "anthropic.key");
  fs.writeFileSync(secretPath, "sk-ant-test-removal-secret\n", { mode: 0o600 });
  await main(["local", "provider", "set", "anthropic", "--from-file", secretPath], fixture.io);
  fixture.commands.length = 0;

  await assert.rejects(
    main(["local", "provider", "remove", "anthropic"], fixture.io),
    /--force/,
  );
  await main(["local", "provider", "remove", "anthropic", "--force"], fixture.io);

  assert.match(fs.readFileSync(path.join(fixture.runtimeDir, "runtime.env"), "utf8"), /ANSWERLAYER_ANTHROPIC_API_KEY=\n/);
  assert.equal(fixture.commands.some(([, args]) => args.includes("--force-recreate")), true);
  assert.equal(fixture.commands.some(([, args]) => args.includes("--volumes")), false);
});

test("local quickstart confirms changes and returns an actionable provider handoff", async () => {
  const fixture = localFixture();
  fixture.io.confirm = async prompt => {
    assert.match(prompt, /^Quick Start will:/);
    assert.match(prompt, /- Pull the AnswerLayer container image/);
    assert.match(prompt, /- Start local containers/);
    assert.match(prompt, /- Create persistent demo data/);
    assert.match(prompt, /Continue\? \[y\/N\] $/);
    return true;
  };
  fixture.io.confirmProvider = async () => {
    throw new Error("JSON quickstart must not request interactive provider input");
  };

  await main(["local", "quickstart", "--json"], fixture.io);

  const result = JSON.parse(fixture.output.text());
  assert.equal(result.status, "provider-required");
  assert.equal(result.cliVersion, "0.1.0");
  assert.equal(result.runtime.status, "ready");
  assert.equal(result.runtime.resolvedImage, fixture.resolvedImage);
  assert.equal(result.demo.status, "ready");
  assert.equal(result.demo.connectionId, "demo-connection-id");
  assert.equal(result.provider.configured, false);
  assert.equal(result.inquiry.status, "not-run");
  assert.deepEqual(result.nextActions.slice(0, 2), [
    "answerlayer local provider set anthropic",
    "answerlayer local quickstart",
  ]);
  assert.doesNotMatch(fixture.output.text(), /al_local_secret/);
  const state = JSON.parse(fs.readFileSync(path.join(fixture.runtimeDir, "state.json"), "utf8"));
  assert.equal(state.quickstart.status, "provider-required");
});

test("interactive local quickstart securely configures the provider and proves first value in one command", async () => {
  const fixture = localFixture();
  const secret = "sk-ant-test-integrated-quickstart-secret";
  const fetchImpl = fixture.io.fetch;
  let restartReadinessChecks = 0;
  fixture.psOutput = JSON.stringify({ Service: "answerlayer", State: "running", Health: "healthy", ExitCode: 0 });
  fixture.io.confirm = async () => true;
  fixture.io.confirmProvider = async prompt => {
    assert.match(prompt, /Configure Anthropic now/);
    return true;
  };
  fixture.io.readSecret = async prompt => {
    assert.equal(prompt, "Anthropic API key: ");
    return secret;
  };
  fixture.io.fetch = async (url, init) => {
    const requestUrl = new URL(String(url));
    const providerRestarted = fixture.commands.some(([, args]) => args.includes("--force-recreate"));
    if (requestUrl.pathname === "/readyz" && providerRestarted) {
      restartReadinessChecks += 1;
      if (restartReadinessChecks === 1) {
        return new Response(JSON.stringify({ status: "starting" }), { status: 503 });
      }
    }
    if (requestUrl.pathname === "/api/v1/inquiry/models") {
      assert.equal(restartReadinessChecks, 2);
    }
    return fetchImpl(url, init);
  };

  await main(["local", "quickstart"], fixture.io);

  assert.equal(restartReadinessChecks, 2);
  assert.match(fixture.output.text(), /credential configured and verified/);
  assert.match(fixture.output.text(), /AnswerLayer quickstart: complete/);
  assert.match(fixture.output.text(), /Model inquiry verified with claude-sonnet-4-6/);
  assert.doesNotMatch(fixture.output.text(), new RegExp(secret));
  assert.doesNotMatch(fixture.errorOutput.text(), new RegExp(secret));
  assert.match(fs.readFileSync(path.join(fixture.runtimeDir, "runtime.env"), "utf8"), new RegExp(secret));
  assert.doesNotMatch(fs.readFileSync(path.join(fixture.runtimeDir, "state.json"), "utf8"), new RegExp(secret));
  assert.equal(fixture.apiRequests.filter(request => request.pathname === "/api/v1/inquiry/sessions").length, 1);
  assert.equal(fixture.apiRequests.filter(request => request.pathname.endsWith("/sync")).length, 1);
  const state = JSON.parse(fs.readFileSync(path.join(fixture.runtimeDir, "state.json"), "utf8"));
  assert.equal(state.quickstart.status, "complete");
});

test("interactive local quickstart transitions from confirmations to hidden input on one terminal", async () => {
  const fixture = localFixture();
  const secret = "sk-ant-test-terminal-transition-secret";
  fixture.psOutput = JSON.stringify({ Service: "answerlayer", State: "running", Health: "healthy", ExitCode: 0 });
  const input = new PassThrough();
  const rawModes = [];
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = value => {
    rawModes.push(value);
    input.isRaw = value;
    return input;
  };
  fixture.io.stdin = input;

  const quickstart = main(["local", "quickstart"], fixture.io);
  await waitForText(fixture.errorOutput, /Quick Start will:/);
  input.write("y\n");
  await waitForText(fixture.errorOutput, /Configure Anthropic now/);
  input.write("\n");
  await waitForText(fixture.errorOutput, /Anthropic API key:/);
  input.write(`${secret}\n`);
  await quickstart;

  assert.deepEqual(rawModes, [true, false]);
  assert.match(fixture.output.text(), /AnswerLayer quickstart: complete/);
  assert.doesNotMatch(fixture.output.text(), new RegExp(secret));
  assert.doesNotMatch(fixture.errorOutput.text(), new RegExp(secret));
  assert.equal(input.isRaw, false);
});

test("interactive local quickstart allows provider setup to be deferred without another command", async () => {
  const fixture = localFixture();
  fixture.io.confirm = async () => true;
  fixture.io.confirmProvider = async () => false;

  await main(["local", "quickstart"], fixture.io);

  assert.match(fixture.output.text(), /AnswerLayer quickstart: provider-required/);
  assert.match(fixture.output.text(), /Rerun answerlayer local quickstart in your terminal/);
  assert.doesNotMatch(fixture.output.text(), /provider set anthropic/);
});

test("local quickstart resumes after provider setup and runs one real inquiry", async () => {
  const fixture = localFixture();
  fixture.io.confirm = async () => true;
  await main(["local", "quickstart", "--json"], fixture.io);
  fixture.psOutput = JSON.stringify({ Service: "answerlayer", State: "running", Health: "healthy", ExitCode: 0 });
  const secretPath = path.join(fixture.tempDir, "anthropic.key");
  const secret = "sk-ant-test-quickstart-secret";
  fs.writeFileSync(secretPath, `${secret}\n`, { mode: 0o600 });
  await main(["local", "provider", "set", "anthropic", "--from-file", secretPath], fixture.io);
  fixture.output.clear();
  await main(["local", "status", "--json"], fixture.io);
  const status = JSON.parse(fixture.output.text());
  assert.equal(status.quickstart.status, "provider-required");
  fixture.output.clear();

  await main(["local", "quickstart", "--yes", "--json"], fixture.io);

  const result = JSON.parse(fixture.output.text());
  assert.equal(result.status, "complete");
  assert.equal(result.provider.status, "verified");
  assert.equal(result.inquiry.status, "verified");
  assert.equal(result.inquiry.sessionId, "quickstart-session-id");
  assert.equal(result.inquiry.model, "claude-sonnet-4-6");
  assert.match(result.inquiry.answer, /January through March/);
  assert.deepEqual(result.inquiry.sqlQueries, ["SELECT month, revenue FROM demo_monthly_revenue"]);
  assert.doesNotMatch(fixture.output.text(), new RegExp(secret));
  assert.equal(fixture.apiRequests.filter(request => request.pathname === "/api/v1/inquiry/sessions").length, 1);
  assert.equal(fixture.apiRequests.filter(request => request.pathname.endsWith("/sync")).length, 1);
  fixture.output.clear();
  await main(["local", "status", "--json"], fixture.io);
  assert.equal(JSON.parse(fixture.output.text()).quickstart.status, "complete");
});

test("local quickstart reuses a completed inquiry on repeat runs", async () => {
  const fixture = localFixture();
  fixture.io.confirm = async () => true;
  await main(["local", "quickstart", "--json"], fixture.io);
  fixture.psOutput = JSON.stringify({ Service: "answerlayer", State: "running", Health: "healthy", ExitCode: 0 });
  const secretPath = path.join(fixture.tempDir, "anthropic.key");
  fs.writeFileSync(secretPath, "sk-ant-test-repeat-secret\n", { mode: 0o600 });
  await main(["local", "provider", "set", "anthropic", "--from-file", secretPath], fixture.io);
  fixture.output.clear();
  await main(["local", "quickstart", "--yes", "--json"], fixture.io);
  const inquiryRequestCount = fixture.apiRequests.filter(request => request.pathname.startsWith("/api/v1/inquiry/sessions")).length;
  const first = JSON.parse(fixture.output.text());
  fixture.output.clear();

  await main(["local", "quickstart", "--yes", "--json"], fixture.io);

  const repeated = JSON.parse(fixture.output.text());
  assert.equal(repeated.inquiry.sessionId, first.inquiry.sessionId);
  assert.equal(
    fixture.apiRequests.filter(request => request.pathname.startsWith("/api/v1/inquiry/sessions")).length,
    inquiryRequestCount,
  );
  assert.equal(fixture.demoApi.connections.length, 1);
});

test("local quickstart makes no changes when confirmation is declined", async () => {
  const fixture = localFixture();
  fixture.io.confirm = async () => false;

  await assert.rejects(main(["local", "quickstart"], fixture.io), /cancelled before making local runtime changes/);

  assert.equal(fixture.commands.length, 0);
  assert.equal(fs.existsSync(fixture.runtimeDir), false);
});

test("local quickstart does not record completion when inquiry fails", async () => {
  const fixture = localFixture();
  fixture.io.confirm = async () => true;
  await main(["local", "quickstart", "--json"], fixture.io);
  fixture.psOutput = JSON.stringify({ Service: "answerlayer", State: "running", Health: "healthy", ExitCode: 0 });
  const secretPath = path.join(fixture.tempDir, "anthropic.key");
  fs.writeFileSync(secretPath, "sk-ant-test-inquiry-failure\n", { mode: 0o600 });
  await main(["local", "provider", "set", "anthropic", "--from-file", secretPath], fixture.io);
  fixture.inquiryError = true;

  await assert.rejects(main(["local", "quickstart", "--yes", "--json"], fixture.io), /model unavailable/);

  const state = JSON.parse(fs.readFileSync(path.join(fixture.runtimeDir, "state.json"), "utf8"));
  assert.notEqual(state.quickstart.status, "complete");
});

test("local start reports an occupied port before starting containers", async () => {
  const fixture = localFixture({ portIsAvailable: false });
  await main(["local", "init"], fixture.io);

  await assert.rejects(main(["local", "start"], fixture.io), /Port 8172 is already in use/);
  assert.equal(fixture.commands.some(([, args]) => args.includes("up") && args.includes("--wait")), false);
});

test("local init preserves an existing explicit port when the CLI default changes", async () => {
  const fixture = localFixture();
  await main(["local", "init", "--port", "8000"], fixture.io);
  await main(["local", "init"], fixture.io);

  const state = JSON.parse(fs.readFileSync(path.join(fixture.runtimeDir, "state.json"), "utf8"));
  assert.equal(state.port, 8000);
  assert.match(fs.readFileSync(path.join(fixture.runtimeDir, "runtime.env"), "utf8"), /ANSWERLAYER_PORT=8000/);
});

test("local reset requires explicit confirmation and deletes only after --force", async () => {
  const fixture = localFixture();
  await main(["local", "init"], fixture.io);

  await assert.rejects(main(["local", "reset"], fixture.io), /reset --force/);
  await main(["local", "reset", "--force"], fixture.io);

  assert.equal(fixture.commands.some(([, args]) => args.includes("down") && args.includes("--volumes")), true);
  assert.match(fixture.output.text(), /Deleted the local AnswerLayer database volume/);
  const state = JSON.parse(fs.readFileSync(path.join(fixture.runtimeDir, "state.json"), "utf8"));
  assert.equal(state.quickstart.status, "not-started");
});

test("separate runtime directories use isolated Compose and persistent resource names", async () => {
  const first = localFixture();
  const second = localFixture();
  await main(["local", "init"], first.io);
  await main(["local", "init"], second.io);

  const firstState = JSON.parse(fs.readFileSync(path.join(first.runtimeDir, "state.json"), "utf8"));
  const secondState = JSON.parse(fs.readFileSync(path.join(second.runtimeDir, "state.json"), "utf8"));
  assert.notEqual(firstState.runtimeId, secondState.runtimeId);
  assert.notEqual(firstState.projectName, secondState.projectName);
  assert.notEqual(firstState.postgresVolume, secondState.postgresVolume);
  assert.notEqual(firstState.networkName, secondState.networkName);

  const firstEnvironment = fs.readFileSync(path.join(first.runtimeDir, "runtime.env"), "utf8");
  const secondEnvironment = fs.readFileSync(path.join(second.runtimeDir, "runtime.env"), "utf8");
  assert.match(firstEnvironment, new RegExp(`ANSWERLAYER_POSTGRES_VOLUME=${firstState.postgresVolume}`));
  assert.match(secondEnvironment, new RegExp(`ANSWERLAYER_POSTGRES_VOLUME=${secondState.postgresVolume}`));

  first.commands.length = 0;
  await main(["local", "reset", "--force"], first.io);
  const resetCommand = first.commands.find(([, args]) => args.includes("--volumes"));
  assert.ok(resetCommand);
  assert.equal(resetCommand[1].includes(firstState.projectName), true);
  assert.equal(resetCommand[1].includes(secondState.projectName), false);
});

test("local init rejects unsupported Docker versions and low disk space", async () => {
  const oldDocker = localFixture({ dockerVersion: "19.03.15" });
  await assert.rejects(main(["local", "init"], oldDocker.io), /Docker Engine 20.10 or newer/);

  const lowDisk = localFixture({ availableBytes: 1024 });
  await assert.rejects(main(["local", "init"], lowDisk.io), /at least 2 GB/);
});

test("requires an explicit base URL when none is configured", async () => {
  const configPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "al-cli-empty-config-")), "config.json");

  await assert.rejects(
    main(["auth", "me", "--api-key", "al_live_test"], {
      env: { ANSWERLAYER_CONFIG: configPath },
      stdin: readableStdin(),
      stdout: captureStream(),
      stderr: captureStream(),
    }),
    /Missing API base URL/,
  );
});

test("query run calls the AnswerLayer API with X-API-Key", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/query/connection-1");
    assert.equal(init.method, "POST");
    assert.equal(init.headers["X-API-Key"], "al_live_test");
    assert.deepEqual(JSON.parse(init.body), {
      query: "select 1",
      params: null,
      row_limit: 1000,
      timeout: 30,
    });

    return new Response(JSON.stringify({
      columns: ["value"],
      rows: [[1]],
      row_count: 1,
    }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "query",
      "run",
      "connection-1",
      "--base-url",
      "https://answerlayer.example",
      "--api-key",
      "al_live_test",
      "--sql",
      "select 1",
      "--json",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), {
    columns: ["value"],
    rows: [[1]],
    row_count: 1,
  });
});

test("semantic entities create maps flags to the semantic API", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/semantic/entities?connection_id=conn-1");
    assert.equal(init.method, "POST");
    assert.equal(init.headers["X-API-Key"], "al_live_test");
    assert.deepEqual(JSON.parse(init.body), {
      name: "orders",
      description: "Customer orders",
      source_table: "public.orders",
      identifier: "id",
    });

    return new Response(JSON.stringify({ id: "entity-1" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "semantic",
      "entities",
      "create",
      "--base-url",
      "https://answerlayer.example",
      "--api-key",
      "al_live_test",
      "--connection",
      "conn-1",
      "--name",
      "orders",
      "--description",
      "Customer orders",
      "--source-table",
      "public.orders",
      "--identifier",
      "id",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), { id: "entity-1" });
});

test("documents upload builds multipart request ergonomically", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "al-cli-upload-"));
  const uploadPath = path.join(tempDir, "sample.md");
  fs.writeFileSync(uploadPath, "# Context\n");

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/context-documents/upload");
    assert.equal(init.method, "POST");
    assert.ok(init.body instanceof FormData);
    assert.equal(init.headers["Content-Type"], undefined);
    assert.equal(init.body.get("title"), "Product context");
    assert.equal(init.body.get("description"), "Shared business definitions");
    assert.equal(init.body.get("file").name, "sample.md");

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "documents",
      "upload",
      uploadPath,
      "--base-url",
      "https://answerlayer.example",
      "--api-key",
      "al_live_test",
      "--title",
      "Product context",
      "--description",
      "Shared business definitions",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), { ok: true });
});

test("inquiry models lists the deployment's available model catalog", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/inquiry/models");
    assert.equal(init.method, "GET");
    return new Response(JSON.stringify({
      default_model: "openai.gpt-5.6-terra",
      models: [{
        id: "openai.gpt-5.6-terra",
        label: "GPT-5.6 Terra",
        description: "Balanced production performance and cost",
        family: "OpenAI",
        transport: "responses",
      }],
    }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "inquiry", "models",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.match(output.text(), /Default model: openai\.gpt-5\.6-terra/);
  assert.match(output.text(), /GPT-5\.6 Terra/);
});

test("inquiry create-session resolves a policy name and exact version", async () => {
  const originalFetch = globalThis.fetch;
  const policyId = "11111111-1111-4111-8111-111111111111";
  const revisionId = "22222222-2222-4222-8222-222222222222";
  const requests = [];

  globalThis.fetch = async (url, init) => {
    const requestUrl = new URL(String(url));
    requests.push({ path: requestUrl.pathname, method: init.method, body: init.body });
    if (requestUrl.pathname === "/api/v1/inquiry-policies") {
      return jsonResponse([{ id: policyId, name: "Finance standard" }]);
    }
    if (requestUrl.pathname === `/api/v1/inquiry-policies/${policyId}`) {
      return jsonResponse({
        id: policyId,
        name: "Finance standard",
        revisions: [{ id: revisionId, version: 2, status: "active" }],
      });
    }
    if (requestUrl.pathname === "/api/v1/inquiry/sessions") {
      assert.deepEqual(JSON.parse(init.body), {
        connection_id: "connection-id",
        policy_id: policyId,
        policy_revision_id: revisionId,
      });
      return jsonResponse({ session_id: "session-id" }, 201);
    }
    return jsonResponse({ detail: "unexpected request" }, 500);
  };

  try {
    await main([
      "inquiry", "create-session",
      "--connection", "connection-id",
      "--policy", "Finance standard",
      "--policy-version", "2",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_test",
      "--json",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: captureStream(),
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(requests.map(({ path, method }) => [method, path]), [
    ["GET", "/api/v1/inquiry-policies"],
    ["GET", `/api/v1/inquiry-policies/${policyId}`],
    ["POST", "/api/v1/inquiry/sessions"],
  ]);
});

test("inquiry-policies create maps typed policy flags", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.equal(new URL(String(url)).pathname, "/api/v1/inquiry-policies");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), {
      name: "Board answers",
      description: "Concise board-ready answers",
      config: {
        output_format: "table_first",
        numeric_precision: { mode: "significant_figures", value: 4 },
        insufficient_data_behavior: "explain_and_stop",
        proxy_behavior: "forbid_unconfirmed",
        evidence: {
          require_identifiers: true,
          require_numeric_support: false,
        },
      },
      administrator_guidance: "Lead with the decision-relevant result.",
    });
    return jsonResponse({ id: "policy-id", name: "Board answers" }, 201);
  };

  try {
    await main([
      "inquiry-policies", "create",
      "--name", "Board answers",
      "--description", "Concise board-ready answers",
      "--output-format", "table_first",
      "--precision-mode", "significant_figures",
      "--precision-value", "4",
      "--insufficient-data", "explain_and_stop",
      "--proxy-behavior", "forbid_unconfirmed",
      "--require-identifiers",
      "--no-require-numeric-support",
      "--guidance", "Lead with the decision-relevant result.",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_test",
      "--json",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: captureStream(),
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("inquiry-policies reject malformed versions and precision values before calling the API", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail("API should not be called");
  const io = {
    env: {},
    stdin: readableStdin(),
    stdout: captureStream(),
    stderr: captureStream(),
  };
  const auth = ["--base-url", "https://answerlayer.example", "--api-key", "al_test"];

  try {
    for (const invalidVersion of ["2.5", "2oops", "0"]) {
      await assert.rejects(
        main([
          "inquiry-policies", "activate",
          "11111111-1111-4111-8111-111111111111",
          invalidVersion,
          ...auth,
        ], io),
        /positive integer or revision UUID/,
      );
    }
    for (const invalidPrecision of ["2.5", "2oops", "16", "0"]) {
      await assert.rejects(
        main([
          "inquiry-policies", "preview",
          "--precision-mode", "significant_figures",
          "--precision-value", invalidPrecision,
          ...auth,
        ], io),
        /precision-value/,
      );
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("inquiry-policies preview, revise, activate, and archive use lifecycle endpoints", async () => {
  const originalFetch = globalThis.fetch;
  const policyId = "11111111-1111-4111-8111-111111111111";
  const baseRevisionId = "22222222-2222-4222-8222-222222222222";
  const candidateRevisionId = "33333333-3333-4333-8333-333333333333";
  const requests = [];

  globalThis.fetch = async (url, init) => {
    const requestUrl = new URL(String(url));
    const body = init.body ? JSON.parse(init.body) : undefined;
    requests.push({ method: init.method, path: requestUrl.pathname, body });
    if (init.method === "GET" && requestUrl.pathname === `/api/v1/inquiry-policies/${policyId}`) {
      return jsonResponse({
        id: policyId,
        revisions: [{ id: candidateRevisionId, version: 2, status: "draft" }],
      });
    }
    return jsonResponse({ id: policyId }, init.method === "POST" ? 201 : 200);
  };

  try {
    const auth = ["--base-url", "https://answerlayer.example", "--api-key", "al_test", "--json"];
    const io = { env: {}, stdin: readableStdin(), stdout: captureStream(), stderr: captureStream() };
    await main([
      "inquiry-policies", "preview",
      "--output-format", "narrative",
      "--precision-mode", "minimum_decimal_places",
      "--precision-value", "2",
      ...auth,
    ], io);
    await main([
      "inquiry-policies", "revise", policyId,
      "--output-format", "concise",
      "--base-revision", baseRevisionId,
      ...auth,
    ], io);
    await main(["inquiry-policies", "activate", policyId, "2", ...auth], io);
    await main(["inquiry-policies", "archive", policyId, ...auth], io);
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(requests, [
    {
      method: "POST",
      path: "/api/v1/inquiry-policies/preview",
      body: {
        config: {
          output_format: "narrative",
          numeric_precision: { mode: "minimum_decimal_places", value: 2 },
        },
      },
    },
    {
      method: "POST",
      path: `/api/v1/inquiry-policies/${policyId}/revisions`,
      body: {
        config: { output_format: "concise" },
        base_revision_id: baseRevisionId,
      },
    },
    {
      method: "GET",
      path: `/api/v1/inquiry-policies/${policyId}`,
      body: undefined,
    },
    {
      method: "POST",
      path: `/api/v1/inquiry-policies/${policyId}/revisions/${candidateRevisionId}/activate`,
      body: undefined,
    },
    {
      method: "POST",
      path: `/api/v1/inquiry-policies/${policyId}/archive`,
      body: undefined,
    },
  ]);
});

test("inquiry-policies manage organization and connection defaults", async () => {
  const originalFetch = globalThis.fetch;
  const policyId = "11111111-1111-4111-8111-111111111111";
  const connectionId = "22222222-2222-4222-8222-222222222222";
  const requests = [];

  globalThis.fetch = async (url, init) => {
    const requestUrl = new URL(String(url));
    requests.push({
      method: init.method,
      path: requestUrl.pathname,
      query: Object.fromEntries(requestUrl.searchParams),
      body: init.body ? JSON.parse(init.body) : undefined,
    });
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    return jsonResponse({ policy_id: policyId });
  };

  try {
    const auth = ["--base-url", "https://answerlayer.example", "--api-key", "al_test", "--json"];
    const io = { env: {}, stdin: readableStdin(), stdout: captureStream(), stderr: captureStream() };
    await main(["inquiry-policies", "set-default", "organization", policyId, ...auth], io);
    await main(["inquiry-policies", "set-default", "connection", connectionId, policyId, ...auth], io);
    await main(["inquiry-policies", "effective", "--connection", connectionId, ...auth], io);
    await main(["inquiry-policies", "clear-default", "connection", connectionId, ...auth], io);
    await main(["inquiry-policies", "clear-default", "organization", ...auth], io);
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(requests, [
    {
      method: "PUT",
      path: "/api/v1/inquiry-policies/defaults/organization",
      query: {},
      body: { policy_id: policyId },
    },
    {
      method: "PUT",
      path: `/api/v1/inquiry-policies/defaults/connections/${connectionId}`,
      query: {},
      body: { policy_id: policyId },
    },
    {
      method: "GET",
      path: "/api/v1/inquiry-policies/defaults/effective",
      query: { connection_id: connectionId },
      body: undefined,
    },
    {
      method: "DELETE",
      path: `/api/v1/inquiry-policies/defaults/connections/${connectionId}`,
      query: {},
      body: undefined,
    },
    {
      method: "DELETE",
      path: "/api/v1/inquiry-policies/defaults/organization",
      query: {},
      body: undefined,
    },
  ]);
});

test("evals suites create maps common flags to the evaluation API", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/evals/suites");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), {
      name: "Revenue checks",
      connection_id: "connection-1",
      description: "Critical revenue questions",
    });
    return new Response(JSON.stringify({ id: "suite-1" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "evals", "suites", "create",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--name", "Revenue checks",
      "--connection", "connection-1",
      "--description", "Critical revenue questions",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), { id: "suite-1" });
});

test("evals suites get preserves complete protected case oracles", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();
  const suite = {
    id: "suite-1",
    cases: [{
      id: "case-1",
      partition: "holdout",
      expected_answer: "Revenue was 1200",
      expected_sql: "select 1200",
      expected_values: [{ type: "number", value: 1200 }],
      oracle_redacted: false,
    }],
  };

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/evals/suites/suite-1");
    assert.equal(init.method, "GET");
    return new Response(JSON.stringify(suite), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "evals", "suites", "get", "suite-1",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--json",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), suite);
});

test("optimize start freezes explicit policies, budgets, models, and selectors", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/semantic-optimization/runs");
    assert.equal(init.method, "POST");
    const body = JSON.parse(init.body);
    assert.equal(body.name, "Exoplanet optimizer");
    assert.equal(body.connection_id, "connection-1");
    assert.equal(body.eval_suite_id, "suite-1");
    assert.deepEqual(body.cases, {
      mode: "selected",
      case_ids: [],
      categories: ["habitability"],
      tags: ["exoearth"],
    });
    assert.deepEqual(body.eligible_component_types, ["entities", "metrics"]);
    assert.equal(body.mode, "fully_automatic");
    assert.equal(body.review_policy, "end_of_run");
    assert.equal(body.promotion_policy, "manual");
    assert.equal(body.models.proposal, "openai.gpt-5.6-terra");
    assert.equal(body.models.analysis, undefined);
    assert.equal(body.models.repair, undefined);
    assert.equal(body.budget.max_iterations, 4);
    assert.equal(body.budget.max_input_tokens, 750000);
    assert.equal(body.budget.max_output_tokens, 125000);
    assert.equal(body.budget.max_agent_turns, 25);
    assert.equal(body.budget.max_validation_attempts, 6);
    assert.equal(body.budget.max_targeted_evals, 2);
    return new Response(JSON.stringify({ id: "run-1", execution_status: "queued" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "optimize", "start",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--name", "Exoplanet optimizer",
      "--connection", "connection-1",
      "--suite", "suite-1",
      "--model", "openai.gpt-5.6-terra",
      "--mode", "fully_automatic",
      "--review-policy", "end_of_run",
      "--promotion-policy", "manual",
      "--component", "entities,metrics",
      "--category", "habitability",
      "--tag", "exoearth",
      "--max-iterations", "4",
      "--max-input-tokens", "750000",
      "--max-output-tokens", "125000",
      "--max-agent-turns", "25",
      "--max-validation-attempts", "6",
      "--max-targeted-evals", "2",
    ], { env: {}, stdin: readableStdin(), stdout: output, stderr: captureStream() });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(JSON.parse(output.text()).id, "run-1");
});

test("optimize start omits token ceilings unless explicitly configured", async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(Object.hasOwn(body.budget, "max_input_tokens"), false);
    assert.equal(Object.hasOwn(body.budget, "max_output_tokens"), false);
    assert.equal(body.budget.max_targeted_evals, 10);
    return new Response(JSON.stringify({ id: "run-1" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "optimize", "start",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--name", "Optimizer",
      "--connection", "connection-1",
      "--suite", "suite-1",
      "--model", "openai.gpt-5.6-luna",
    ], { env: {}, stdin: readableStdin(), stdout: captureStream(), stderr: captureStream() });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("optimize start uses the explicit proposal model for the coherent agent", async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.models.eval_execution, "openai.eval-model");
    assert.equal(body.models.proposal, "openai.proposal-model");
    assert.equal(body.models.analysis, undefined);
    return new Response(JSON.stringify({ id: "run-1" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "optimize", "start",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--name", "Optimizer",
      "--connection", "connection-1",
      "--suite", "suite-1",
      "--eval-model", "openai.eval-model",
      "--proposal-model", "openai.proposal-model",
    ], { env: {}, stdin: readableStdin(), stdout: captureStream(), stderr: captureStream() });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("optimize start uses the shared model for eval and the coherent agent", async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.models.eval_execution, "openai.shared-model");
    assert.equal(body.models.proposal, "openai.shared-model");
    assert.equal(body.models.analysis, undefined);
    return new Response(JSON.stringify({ id: "run-1" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "optimize", "start",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--name", "Optimizer",
      "--connection", "connection-1",
      "--suite", "suite-1",
      "--model", "openai.shared-model",
    ], { env: {}, stdin: readableStdin(), stdout: captureStream(), stderr: captureStream() });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("optimize start rejects obsolete analysis-model usage", async () => {
  await assert.rejects(
    main([
      "optimize", "start",
      "--base-url", "https://answerlayer.example",
      "--name", "Optimizer",
      "--connection", "connection-1",
      "--suite", "suite-1",
      "--model", "openai.shared-model",
      "--analysis-model", "openai.old-analysis-model",
    ], { env: {}, stdin: readableStdin(), stdout: captureStream(), stderr: captureStream() }),
    /--analysis-model was removed; use --proposal-model/,
  );
});

test("optimize start rejects fractional and out-of-range agent budgets", async () => {
  const base = [
    "optimize", "start",
    "--base-url", "https://answerlayer.example",
    "--name", "Optimizer",
    "--connection", "connection-1",
    "--suite", "suite-1",
    "--model", "openai.shared-model",
  ];

  await assert.rejects(
    main([...base, "--max-agent-turns", "1.5"], {
      env: {}, stdin: readableStdin(), stdout: captureStream(), stderr: captureStream(),
    }),
    /--max-agent-turns to be an integer from 1 to 200/,
  );
  await assert.rejects(
    main([...base, "--max-targeted-evals=-1"], {
      env: {}, stdin: readableStdin(), stdout: captureStream(), stderr: captureStream(),
    }),
    /--max-targeted-evals to be an integer from 0 to 25/,
  );
});

test("optimize approve uses the explicit review endpoint", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/semantic-optimization/runs/run-1/decision");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), { decision: "approve", reason: "Looks good" });
    return new Response(JSON.stringify({ id: "run-1" }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    await main([
      "optimize", "approve", "run-1", "--reason", "Looks good",
      "--base-url", "https://answerlayer.example", "--api-key", "al_live_test", "--json",
    ], { env: {}, stdin: readableStdin(), stdout: captureStream(), stderr: captureStream() });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("optimize promote sends the caller-observed base hash", async () => {
  const originalFetch = globalThis.fetch;
  const baseHash = "a".repeat(64);
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/semantic-optimization/runs/run-1/promote");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), {
      reason: "Ship it",
      expected_active_sha256: baseHash,
    });
    return new Response(JSON.stringify({ id: "run-1" }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    await main([
      "optimize", "promote", "run-1", "--base-hash", baseHash, "--reason", "Ship it",
      "--base-url", "https://answerlayer.example", "--api-key", "al_live_test", "--json",
    ], { env: {}, stdin: readableStdin(), stdout: captureStream(), stderr: captureStream() });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("optimize start rejects an empty structured models object", async () => {
  await assert.rejects(
    main([
      "optimize", "start",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--data", JSON.stringify({
        name: "Optimizer",
        connection_id: "connection-1",
        eval_suite_id: "suite-1",
        models: {},
      }),
    ], { env: {}, stdin: readableStdin(), stdout: captureStream(), stderr: captureStream() }),
    /requires --model or both --eval-model and --proposal-model/,
  );
});

test("evals cases create accepts evaluator flags and repeated constraints", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/evals/suites/suite-1/cases");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), {
      title: "Monthly revenue",
      question: "What was revenue last month?",
      category: "Revenue",
      partition: "holdout",
      expected_sql: "select sum(amount) from orders",
      expected_values: [1200, "USD"],
      oracle_sources: [
        {
          kind: "external",
          title: "Revenue definition",
          url: "https://example.com/revenue",
        },
      ],
      required_tools: ["query_database", "format_answer"],
      forbidden_tools: ["web_search"],
      tags: ["revenue", "critical"],
      evaluator_config: { answer_similarity_weight: 0.5 },
      numeric_tolerance: 0.1,
      pass_threshold: 90,
    });
    return new Response(JSON.stringify({ id: "case-1" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "evals", "cases", "create", "suite-1",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--title", "Monthly revenue",
      "--question", "What was revenue last month?",
      "--category", "Revenue",
      "--partition", "holdout",
      "--expected-sql", "select sum(amount) from orders",
      "--expected-values", '[1200,"USD"]',
      "--oracle-sources", '[{"kind":"external","title":"Revenue definition","url":"https://example.com/revenue"}]',
      "--required-tool", "query_database,format_answer",
      "--forbidden-tool", "web_search",
      "--tag", "revenue",
      "--tag", "critical",
      "--evaluator-config", '{"answer_similarity_weight":0.5}',
      "--numeric-tolerance", "0.1",
      "--pass-threshold", "90",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), { id: "case-1" });
});

test("evals cases reject non-array oracle sources before calling the API", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail("API should not be called");

  try {
    await assert.rejects(
      main([
        "evals", "cases", "create", "suite-1",
        "--base-url", "https://answerlayer.example",
        "--api-key", "al_live_test",
        "--title", "Monthly revenue",
        "--question", "What was revenue last month?",
        "--expected-answer", "Revenue was 1200",
        "--oracle-sources", '{"kind":"external"}',
      ], {
        env: {},
        stdin: readableStdin(),
        stdout: captureStream(),
        stderr: captureStream(),
      }),
      /Expected --oracle-sources to be a JSON array/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("evals cases update accepts a category", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/evals/cases/case-1");
    assert.equal(init.method, "PATCH");
    assert.deepEqual(JSON.parse(init.body), { category: "Finance" });
    return new Response(JSON.stringify({ id: "case-1", category: "Finance" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "evals", "cases", "update", "case-1",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--category", "Finance",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), { id: "case-1", category: "Finance" });
});

test("ontologies create maps the stable domain identity", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/ontologies");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), {
      domain_key: "exoplanet-archive",
      name: "Exoplanet Archive",
      description: "Logical vocabulary for archive claims",
    });
    return new Response(JSON.stringify({ id: "ontology-1" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "ontologies", "create",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--domain-key", "exoplanet-archive",
      "--name", "Exoplanet Archive",
      "--description", "Logical vocabulary for archive claims",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), { id: "ontology-1" });
});

test("ontologies version create uploads exact TFF0 source and predecessor", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();
  const sourcePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "al-cli-tff-")), "ontology.tff");
  const source = "% exoplanets\ntff(planet_type, type, planet: $tType).\n";
  fs.writeFileSync(sourcePath, source);

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/ontologies/ontology-1/versions");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), {
      source_text: source,
      predecessor_version_id: "version-1",
    });
    return new Response(JSON.stringify({ id: "version-2", version_number: 2 }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "ontologies", "version", "create", "ontology-1",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--file", sourcePath,
      "--predecessor", "version-1",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(JSON.parse(output.text()).version_number, 2);
});

test("ontologies version freeze and export use lifecycle endpoints", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();
  const exportPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "al-cli-tff-")), "ontology.tff");
  const calls = [];

  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method });
    if (String(url).endsWith("/freeze")) {
      return new Response(JSON.stringify({ id: "version-2", status: "frozen" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("tff(planet_type, type, planet: $tType).\n", {
      status: 200,
      headers: { "content-type": "text/plain" },
    });
  };

  try {
    const io = { env: {}, stdin: readableStdin(), stdout: output, stderr: captureStream() };
    const auth = ["--base-url", "https://answerlayer.example", "--api-key", "al_live_test"];
    await main(["ontologies", "version", "freeze", "version-2", ...auth], io);
    output.clear();
    await main(["ontologies", "version", "export", "version-2", ...auth, "--output", exportPath], io);
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(calls, [
    {
      url: "https://answerlayer.example/api/v1/ontologies/versions/version-2/freeze",
      method: "POST",
    },
    {
      url: "https://answerlayer.example/api/v1/ontologies/versions/version-2/source",
      method: "GET",
    },
  ]);
  assert.equal(fs.readFileSync(exportPath, "utf8"), "tff(planet_type, type, planet: $tType).\n");
});

test("generation start accepts authoring eval context flags", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/semantic/jobs");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), {
      connection_id: "connection-1",
      component_type: "metrics",
      prompt: "Improve habitability concepts",
      model: "luna",
      eval_suite_id: "suite-1",
      eval_case_ids: ["case-1", "case-2", "case-3"],
    });
    return new Response(JSON.stringify({ id: "job-1", status: "queued" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "generation", "start",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--connection", "connection-1",
      "--component-type", "metrics",
      "--prompt", "Improve habitability concepts",
      "--model", "luna",
      "--eval-suite", "suite-1",
      "--eval-case", "case-1,case-2",
      "--eval-case-id", "case-3",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), { id: "job-1", status: "queued" });
});

test("evals runs create sends selected case IDs", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/evals/runs");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), {
      suite_id: "suite-1",
      label: "Focused smoke run",
      case_ids: ["case-1", "case-2", "case-3"],
      categories: ["Revenue", "Finance", "Sales, Americas"],
    });
    return new Response(JSON.stringify({ run_id: "run-1", status: "queued" }), {
      status: 202,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "evals", "runs", "create", "suite-1",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--label", "Focused smoke run",
      "--case", "case-1,case-2",
      "--case-id", "case-3",
      "--category", "Revenue",
      "--category", "Finance",
      "--category", "Sales, Americas",
      "--category", "Revenue",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), { run_id: "run-1", status: "queued" });
});

test("evals runs create can disable the semantic layer", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/evals/runs");
    assert.deepEqual(JSON.parse(init.body), {
      suite_id: "suite-1",
      use_semantic_layer: false,
    });
    return new Response(JSON.stringify({ run_id: "run-1", status: "queued" }), {
      status: 202,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "evals", "runs", "create", "suite-1",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--no-semantic-layer",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), { run_id: "run-1", status: "queued" });
});

test("evals runs create sends the case concurrency limit", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/evals/runs");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), {
      suite_id: "suite-1",
      case_concurrency: 4,
    });
    return new Response(JSON.stringify({ run_id: "run-1", status: "queued" }), {
      status: 202,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "evals", "runs", "create", "suite-1",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--concurrency", "4",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), { run_id: "run-1", status: "queued" });
});

test("evals runs create validates the case concurrency limit", async () => {
  for (const concurrency of ["0", "9", "2.5", "many"]) {
    await assert.rejects(
      main([
        "evals", "runs", "create", "suite-1",
        "--base-url", "https://answerlayer.example",
        "--api-key", "al_live_test",
        "--concurrency", concurrency,
      ], {
        env: {},
        stdin: readableStdin(),
        stdout: captureStream(),
        stderr: captureStream(),
      }),
      /Expected --concurrency to be an integer from 1 to 8/,
    );
  }
});

test("evals runs create-batch sends suite ids and shared configuration", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/evals/runs/batch");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), {
      suite_ids: ["suite-1", "suite-2", "suite-3"],
      label: "Release candidate",
      model: "moonshotai.kimi-k2.5",
      use_semantic_layer: false,
      case_concurrency: 4,
    });
    return new Response(JSON.stringify({
      runs: [
        { suite_id: "suite-1", run_id: "run-1", status: "queued" },
        { suite_id: "suite-2", run_id: "run-2", status: "queued" },
        { suite_id: "suite-3", run_id: "run-3", status: "queued" },
      ],
    }), {
      status: 202,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "evals", "runs", "create-batch", "suite-1",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--suite", "suite-2,suite-3",
      "--label", "Release candidate",
      "--model", "moonshotai.kimi-k2.5",
      "--no-semantic-layer",
      "--concurrency", "4",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(JSON.parse(output.text()).runs.length, 3);
});

test("evals runs create-batch validates suite selection", async () => {
  const common = [
    "--base-url", "https://answerlayer.example",
    "--api-key", "al_live_test",
  ];

  await assert.rejects(
    main(["evals", "runs", "create-batch", "suite-1", ...common], {
      env: {},
      stdin: readableStdin(),
      stdout: captureStream(),
      stderr: captureStream(),
    }),
    /requires 2 to 20 suite ids/,
  );
  await assert.rejects(
    main([
      "evals", "runs", "create-batch", "suite-1", "suite-1", ...common,
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: captureStream(),
      stderr: captureStream(),
    }),
    /requires distinct suite ids/,
  );
});

test("evals runs create-batch validates concurrency from structured input", async () => {
  for (const concurrency of [9, 2.5, true, [4], { value: 4 }, null]) {
    await assert.rejects(
      main([
        "evals", "runs", "create-batch",
        "--base-url", "https://answerlayer.example",
        "--api-key", "al_live_test",
        "--data", JSON.stringify({
          suite_ids: ["suite-1", "suite-2"],
          case_concurrency: concurrency,
        }),
      ], {
        env: {},
        stdin: readableStdin(),
        stdout: captureStream(),
        stderr: captureStream(),
      }),
      /Expected --concurrency to be an integer from 1 to 8/,
    );
  }
});

test("evals runs update renames a run", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/evals/runs/run-1");
    assert.equal(init.method, "PATCH");
    assert.deepEqual(JSON.parse(init.body), { label: "Prompt experiment B" });
    return new Response(JSON.stringify({ id: "run-1", label: "Prompt experiment B" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "evals", "runs", "update", "run-1",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--label", "Prompt experiment B",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), { id: "run-1", label: "Prompt experiment B" });
});

test("evals runs update requires a label", async () => {
  await assert.rejects(
    main([
      "evals", "runs", "update", "run-1",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: captureStream(),
      stderr: captureStream(),
    }),
    /evals runs update requires --label/,
  );
});
test("evals runs compare sends the requested baseline", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/evals/runs/run-2/compare?baseline_run_id=run-1");
    assert.equal(init.method, "GET");
    return new Response(JSON.stringify({ regressions: 0 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "evals", "runs", "compare", "run-2",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--baseline", "run-1",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), { regressions: 0 });
});

test("evals runs analyze preserves structured findings and evidence identifiers", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();
  const analysis = {
    run_id: "run-2",
    analysis_version: "1",
    method: "deterministic_rules",
    analysis_status: "complete",
    total_case_count: 1,
    analyzed_case_count: 1,
    failed_case_count: 1,
    warning_case_count: 0,
    unclassified_case_count: 0,
    findings: [{
      code: "sql_result_mismatch",
      category: "query_generation_or_sql_execution",
      title: "SQL results did not match",
      severity: "failure",
      observed_summary: "1 case returned SQL rows that did not satisfy the configured result check.",
      recommendations: [],
      affected_case_count: 1,
      affected_case_result_ids: ["result-1"],
      affected_cases_truncated: false,
      evidence_count: 1,
      evidence_ids: ["case_result:result-1:criterion.result_match"],
      evidence_truncated: false,
    }],
    evidence_count: 1,
    evidence: [{
      id: "case_result:result-1:criterion.result_match",
      case_result_id: "result-1",
      eval_case_id: "case-1",
      case_title: "Monthly revenue",
      source: "criterion.result_match",
      observation: "The SQL result match check failed with score 0.",
      details: { score: 0 },
      details_truncated: false,
    }],
    evidence_truncated: false,
    caveat: "Findings summarize stored evidence.",
  };

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/evals/runs/run-2/analysis");
    assert.equal(init.method, "GET");
    return new Response(JSON.stringify(analysis), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "evals", "runs", "analyze", "run-2",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--json",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), analysis);
});

test("pipelines list includes archived resources only when requested", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(
      String(url),
      "https://answerlayer.example/api/v1/api-pipelines?include_archived=true",
    );
    assert.equal(init.method, "GET");
    return new Response(JSON.stringify([{ id: "pipeline-1", name: "REMPLAN", status: "active" }]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "pipelines", "list",
      "--include-archived",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--json",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), [
    { id: "pipeline-1", name: "REMPLAN", status: "active" },
  ]);
});

test("pipelines create submits name and description", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/api-pipelines");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), {
      name: "REMPLAN Census",
      description: "Customer-owned census pipeline",
    });
    return new Response(JSON.stringify({ id: "pipeline-1", status: "draft" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "pipelines", "create",
      "--name", "REMPLAN Census",
      "--description", "Customer-owned census pipeline",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), { id: "pipeline-1", status: "draft" });
});

test("pipelines update can rename and explicitly clear description", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://answerlayer.example/api/v1/api-pipelines/pipeline-1");
    assert.equal(init.method, "PATCH");
    assert.deepEqual(JSON.parse(init.body), {
      name: "National Census",
      description: null,
    });
    return new Response(JSON.stringify({ id: "pipeline-1", status: "active" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "pipelines", "update", "pipeline-1",
      "--name", "National Census",
      "--clear-description",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), { id: "pipeline-1", status: "active" });
});

test("pipelines update rejects conflicting or empty input without making a request", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail("API should not be called");
  const io = () => ({
    env: {},
    stdin: readableStdin(),
    stdout: captureStream(),
    stderr: captureStream(),
  });
  const auth = [
    "--base-url", "https://answerlayer.example",
    "--api-key", "al_live_test",
  ];

  try {
    await assert.rejects(
      main([
        "pipelines", "update", "pipeline-1",
        "--description", "keep me",
        "--clear-description",
        ...auth,
      ], io()),
      /either --description or --clear-description/,
    );
    await assert.rejects(
      main([
        "pipelines", "update", "pipeline-1",
        "--clear-description",
        "--data", JSON.stringify({ description: "override" }),
        ...auth,
      ], io()),
      /cannot combine --clear-description with input data containing description/,
    );
    await assert.rejects(
      main(["pipelines", "update", "pipeline-1", ...auth], io()),
      /pipelines update requires/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("pipelines update rejects piped description when clearing without making a request", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail("API should not be called");
  const stdin = Readable.from([JSON.stringify({ description: "override" })]);

  try {
    await assert.rejects(
      main([
        "pipelines", "update", "pipeline-1",
        "--clear-description",
        "--base-url", "https://answerlayer.example",
        "--api-key", "al_live_test",
      ], {
        env: {},
        stdin,
        stdout: captureStream(),
        stderr: captureStream(),
      }),
      /cannot combine --clear-description with input data containing description/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("pipelines revisions diff requires and sends an exact base revision", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(
      String(url),
      "https://answerlayer.example/api/v1/api-pipelines/pipeline-1/revisions/revision-2/diff?against=revision-1",
    );
    assert.equal(init.method, "GET");
    return new Response(JSON.stringify({ config_changes: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "pipelines", "revisions", "diff", "pipeline-1", "revision-2",
      "--against", "revision-1",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--json",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), { config_changes: [] });
});

test("pipelines revisions diff rejects a missing base revision without making a request", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail("API should not be called");

  try {
    await assert.rejects(
      main([
        "pipelines", "revisions", "diff", "pipeline-1", "revision-2",
        "--base-url", "https://answerlayer.example",
        "--api-key", "al_live_test",
      ], {
        env: {},
        stdin: readableStdin(),
        stdout: captureStream(),
        stderr: captureStream(),
      }),
      /requires --against <revision-id>/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("pipelines revisions push uploads the package and non-secret config", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "al-cli-pipeline-"));
  const packagePath = path.join(tempDir, "pipeline.zip");
  const configPath = path.join(tempDir, "config.json");
  fs.writeFileSync(packagePath, "fixture package");
  fs.writeFileSync(configPath, JSON.stringify({ years: [2016, 2021] }));

  globalThis.fetch = async (url, init) => {
    assert.equal(
      String(url),
      "https://answerlayer.example/api/v1/api-pipelines/pipeline-1/revisions",
    );
    assert.equal(init.method, "POST");
    assert.ok(init.body instanceof FormData);
    assert.equal(init.headers["Content-Type"], undefined);
    assert.equal(init.body.get("package").name, "pipeline.zip");
    assert.deepEqual(JSON.parse(init.body.get("config_json")), { years: [2016, 2021] });
    return new Response(JSON.stringify({ id: "revision-1", revision_number: 1 }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "pipelines", "revisions", "push", "pipeline-1",
      "--package", packagePath,
      "--config-file", configPath,
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), { id: "revision-1", revision_number: 1 });
});

test("pipelines revisions validate waits for the exact run", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();
  const errorOutput = captureStream();
  const requests = [];

  globalThis.fetch = async (url, init) => {
    requests.push([init.method, new URL(String(url)).pathname]);
    const status = requests.length === 1 ? "running" : "succeeded";
    return new Response(JSON.stringify({ id: "run-1", status, summary: { fixtures: 1 } }), {
      status: requests.length === 1 ? 202 : 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "pipelines", "revisions", "validate", "pipeline-1", "revision-1",
      "--wait",
      "--poll-interval", "0",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--json",
    ], {
      env: {},
      stdin: readableStdin(),
      stdout: output,
      stderr: errorOutput,
      sleep: async () => {},
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(requests, [
    ["POST", "/api/v1/api-pipelines/pipeline-1/revisions/revision-1/validate"],
    ["GET", "/api/v1/api-pipelines/pipeline-1/runs/run-1"],
  ]);
  assert.deepEqual(JSON.parse(output.text()), {
    id: "run-1",
    status: "succeeded",
    summary: { fixtures: 1 },
  });
  assert.match(errorOutput.text(), /Waiting for pipeline run run-1/);
});

test("pipelines revisions connection-test waits for the exact revision run", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];

  globalThis.fetch = async (url, init) => {
    requests.push([init.method, new URL(String(url)).pathname]);
    const status = requests.length === 1 ? "running" : "succeeded";
    return new Response(JSON.stringify({ id: "run-test", status }), {
      status: requests.length === 1 ? 202 : 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "pipelines", "revisions", "connection-test", "pipeline-1", "revision-1",
      "--wait", "--poll-interval", "0", "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test", "--json",
    ], {
      env: {}, stdin: readableStdin(), stdout: captureStream(),
      stderr: captureStream(), sleep: async () => {},
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(requests, [
    ["POST", "/api/v1/api-pipelines/pipeline-1/revisions/revision-1/connection-test"],
    ["GET", "/api/v1/api-pipelines/pipeline-1/runs/run-test"],
  ]);
});

test("pipelines revisions probe sends all explicit safety limits", async () => {
  const originalFetch = globalThis.fetch;
  let received;

  globalThis.fetch = async (url, init) => {
    received = {
      method: init.method,
      path: new URL(String(url)).pathname,
      body: JSON.parse(init.body),
    };
    return new Response(JSON.stringify({ id: "run-probe", status: "queued" }), {
      status: 202,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "pipelines", "revisions", "probe", "pipeline-1", "revision-1",
      "--request-limit", "2", "--row-limit", "100", "--byte-limit", "4096",
      "--runtime-limit", "60", "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test", "--json",
    ], {
      env: {}, stdin: readableStdin(), stdout: captureStream(), stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(received, {
    method: "POST",
    path: "/api/v1/api-pipelines/pipeline-1/revisions/revision-1/probe",
    body: {
      request_limit: 2,
      row_limit: 100,
      byte_limit: 4096,
      runtime_limit_seconds: 60,
    },
  });
});

test("pipelines revisions probe sends limits before waiting for the exact run", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    requests.push({
      method: init.method,
      path: new URL(String(url)).pathname,
      body: init.body ? JSON.parse(init.body) : undefined,
    });
    const status = requests.length === 1 ? "running" : "succeeded";
    return new Response(JSON.stringify({ id: "run-probe", status }), {
      status: requests.length === 1 ? 202 : 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "pipelines", "revisions", "probe", "pipeline-1", "revision-1",
      "--request-limit", "2", "--row-limit", "100", "--byte-limit", "4096",
      "--runtime-limit", "60", "--wait", "--poll-interval", "0",
      "--base-url", "https://answerlayer.example", "--api-key", "al_live_test",
      "--json",
    ], {
      env: {}, stdin: readableStdin(), stdout: output, stderr: captureStream(),
      sleep: async () => {},
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(requests, [
    {
      method: "POST",
      path: "/api/v1/api-pipelines/pipeline-1/revisions/revision-1/probe",
      body: {
        request_limit: 2,
        row_limit: 100,
        byte_limit: 4096,
        runtime_limit_seconds: 60,
      },
    },
    {
      method: "GET",
      path: "/api/v1/api-pipelines/pipeline-1/runs/run-probe",
      body: undefined,
    },
  ]);
  assert.equal(JSON.parse(output.text()).status, "succeeded");
});

test("pipelines revisions probe requires every safety limit before requesting", async () => {
  const originalFetch = globalThis.fetch;
  let requested = false;
  globalThis.fetch = async () => {
    requested = true;
    throw new Error("unexpected request");
  };

  try {
    await assert.rejects(
      main([
        "pipelines", "revisions", "probe", "pipeline-1", "revision-1",
        "--request-limit", "2", "--row-limit", "100", "--runtime-limit", "60",
        "--base-url", "https://answerlayer.example", "--api-key", "al_live_test",
      ], {
        env: {}, stdin: readableStdin(), stdout: captureStream(), stderr: captureStream(),
      }),
      /requires --byte-limit/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(requested, false);
});

test("pipelines runs start returns failure evidence and a failing exit", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();
  let requestCount = 0;

  globalThis.fetch = async () => {
    requestCount += 1;
    const status = requestCount === 1 ? "running" : "failed";
    return new Response(JSON.stringify({
      id: "run-2",
      status,
      error: status === "failed" ? "Fixture contract failed" : null,
    }), {
      status: requestCount === 1 ? 202 : 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await assert.rejects(
      main([
        "pipelines", "runs", "start", "pipeline-1",
        "--wait",
        "--poll-interval", "0",
        "--base-url", "https://answerlayer.example",
        "--api-key", "al_live_test",
        "--json",
      ], {
        env: {},
        stdin: readableStdin(),
        stdout: output,
        stderr: captureStream(),
        sleep: async () => {},
      }),
      error => error.exitCode === 1 && /Fixture contract failed/.test(error.message),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(JSON.parse(output.text()), {
    id: "run-2",
    status: "failed",
    error: "Fixture contract failed",
  });
});

test("pipelines runs list reports run history and active-run state", async () => {
  const originalFetch = globalThis.fetch;
  const output = captureStream();

  globalThis.fetch = async (url, init) => {
    assert.equal(
      String(url),
      "https://answerlayer.example/api/v1/api-pipelines/pipeline-1/runs?limit=25&offset=5&status=running&trigger=manual",
    );
    assert.equal(init.method, "GET");
    return new Response(JSON.stringify({
      runs: [{ id: "run-1", status: "running" }],
      total: 1,
      active_run: { id: "run-1", status: "running" },
      last_success: null,
    }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "pipelines", "runs", "list", "pipeline-1",
      "--limit", "25", "--offset", "5", "--status", "running", "--trigger", "manual",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
      "--json",
    ], {
      env: {}, stdin: readableStdin(), stdout: output, stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(JSON.parse(output.text()).active_run.id, "run-1");
});

test("pipelines runs start sends explicit dataset scope and idempotency", async () => {
  const originalFetch = globalThis.fetch;
  let body;
  globalThis.fetch = async (url, init) => {
    assert.equal(
      String(url),
      "https://answerlayer.example/api/v1/api-pipelines/pipeline-1/runs",
    );
    assert.equal(init.method, "POST");
    body = JSON.parse(init.body);
    return new Response(JSON.stringify({ id: "run-scoped", status: "queued" }), {
      status: 202,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "pipelines", "runs", "start", "pipeline-1",
      "--dataset", "agep,agepxbplp", "--dataset", "income",
      "--idempotency-key", "backfill-2021",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
    ], {
      env: {}, stdin: readableStdin(), stdout: captureStream(), stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(body, {
    datasets: ["agep", "agepxbplp", "income"],
    idempotency_key: "backfill-2021",
  });
});

test("pipelines runs retry sends a new idempotency key", async () => {
  const originalFetch = globalThis.fetch;
  let body;
  globalThis.fetch = async (url, init) => {
    assert.equal(
      String(url),
      "https://answerlayer.example/api/v1/api-pipelines/pipeline-1/runs/run-1/retry",
    );
    body = JSON.parse(init.body);
    return new Response(JSON.stringify({ id: "run-2", status: "queued" }), {
      status: 202,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await main([
      "pipelines", "runs", "retry", "pipeline-1", "run-1",
      "--idempotency-key", "retry-1",
      "--base-url", "https://answerlayer.example",
      "--api-key", "al_live_test",
    ], {
      env: {}, stdin: readableStdin(), stdout: captureStream(), stderr: captureStream(),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(body, { idempotency_key: "retry-1" });
});

test("pipeline schedule commands use the install-local schedule API", async () => {
  const originalFetch = globalThis.fetch;
  const cases = [
    { argv: ["get"], method: "GET" },
    {
      argv: ["set", "--expression", "rate(1 day)", "--paused"],
      method: "PUT",
      body: { schedule_expression: "rate(1 day)", enabled: false },
    },
    {
      argv: ["set", "--expression", "rate(2 days)"],
      method: "PUT",
      body: { schedule_expression: "rate(2 days)", enabled: false },
    },
    {
      argv: ["set", "--expression", "rate(3 days)", "--armed"],
      method: "PUT",
      body: { schedule_expression: "rate(3 days)", enabled: true },
    },
    {
      argv: ["update", "--expression", "cron(0 2 * * ? *)"],
      method: "PATCH",
      body: { schedule_expression: "cron(0 2 * * ? *)" },
    },
    { argv: ["pause"], method: "POST", suffix: "/pause" },
    { argv: ["resume"], method: "POST", suffix: "/resume" },
    { argv: ["delete"], method: "DELETE", status: 204 },
  ];

  try {
    for (const testCase of cases) {
      globalThis.fetch = async (url, init) => {
        assert.equal(init.method, testCase.method);
        assert.equal(
          new URL(String(url)).pathname,
          `/api/v1/api-pipelines/pipeline-1/schedule${testCase.suffix || ""}`,
        );
        if (testCase.body) assert.deepEqual(JSON.parse(init.body), testCase.body);
        return new Response(
          testCase.status === 204 ? null : JSON.stringify({ enabled: true }),
          {
            status: testCase.status || 200,
            headers: testCase.status === 204
              ? {}
              : { "content-type": "application/json" },
          },
        );
      };
      await main([
        "pipelines", "schedule", ...testCase.argv, "pipeline-1",
        "--base-url", "https://answerlayer.example",
        "--api-key", "al_live_test",
      ], {
        env: {}, stdin: readableStdin(), stdout: captureStream(), stderr: captureStream(),
      });
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("pipeline schedule set requires an expression before requesting", async () => {
  const originalFetch = globalThis.fetch;
  let requested = false;
  globalThis.fetch = async () => {
    requested = true;
    return new Response();
  };
  try {
    await assert.rejects(
      main([
        "pipelines", "schedule", "set", "pipeline-1",
        "--base-url", "https://answerlayer.example",
        "--api-key", "al_live_test",
      ], {
        env: {}, stdin: readableStdin(), stdout: captureStream(), stderr: captureStream(),
      }),
      /requires --expression/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(requested, false);
});

test("pipeline lifecycle commands target exact revisions and runs", async () => {
  const originalFetch = globalThis.fetch;
  const cases = [
    {
      argv: ["pipelines", "get", "pipeline-1"],
      method: "GET",
      pathname: "/api/v1/api-pipelines/pipeline-1",
    },
    {
      argv: ["pipelines", "disable", "pipeline-1"],
      method: "POST",
      pathname: "/api/v1/api-pipelines/pipeline-1/disable",
    },
    {
      argv: ["pipelines", "enable", "pipeline-1"],
      method: "POST",
      pathname: "/api/v1/api-pipelines/pipeline-1/enable",
    },
    {
      argv: ["pipelines", "revisions", "list", "pipeline-1"],
      method: "GET",
      pathname: "/api/v1/api-pipelines/pipeline-1/revisions",
    },
    {
      argv: ["pipelines", "revisions", "get", "pipeline-1", "revision-1"],
      method: "GET",
      pathname: "/api/v1/api-pipelines/pipeline-1/revisions/revision-1",
    },
    {
      argv: ["pipelines", "revisions", "promote", "pipeline-1", "revision-1"],
      method: "POST",
      pathname: "/api/v1/api-pipelines/pipeline-1/revisions/revision-1/promote",
    },
    {
      argv: ["pipelines", "revisions", "rollback", "pipeline-1", "revision-1"],
      method: "POST",
      pathname: "/api/v1/api-pipelines/pipeline-1/revisions/revision-1/rollback",
    },
    {
      argv: ["pipelines", "runs", "get", "pipeline-1", "run-1"],
      method: "GET",
      pathname: "/api/v1/api-pipelines/pipeline-1/runs/run-1",
    },
    {
      argv: ["pipelines", "runs", "retry", "pipeline-1", "run-1"],
      method: "POST",
      pathname: "/api/v1/api-pipelines/pipeline-1/runs/run-1/retry",
    },
    {
      argv: ["pipelines", "runs", "cancel", "pipeline-1", "run-1"],
      method: "POST",
      pathname: "/api/v1/api-pipelines/pipeline-1/runs/run-1/cancel",
    },
    {
      argv: ["pipelines", "archive", "pipeline-1"],
      method: "DELETE",
      pathname: "/api/v1/api-pipelines/pipeline-1",
    },
  ];

  try {
    for (const testCase of cases) {
      const output = captureStream();
      globalThis.fetch = async (url, init) => {
        assert.equal(init.method, testCase.method);
        assert.equal(new URL(String(url)).pathname, testCase.pathname);
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      };
      await main([
        ...testCase.argv,
        "--base-url", "https://answerlayer.example",
        "--api-key", "al_live_test",
      ], {
        env: {},
        stdin: readableStdin(),
        stdout: output,
        stderr: captureStream(),
      });
      assert.deepEqual(JSON.parse(output.text()), { ok: true });
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("pipelines revisions push rejects non-object configuration", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail("API should not be called");

  try {
    await assert.rejects(
      main([
        "pipelines", "revisions", "push", "pipeline-1", "fixture.zip",
        "--config", "[]",
        "--base-url", "https://answerlayer.example",
        "--api-key", "al_live_test",
      ], {
        env: {},
        stdin: readableStdin(),
        stdout: captureStream(),
        stderr: captureStream(),
      }),
      /config must be a JSON object/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function readableStdin() {
  const stream = Readable.from([]);
  stream.isTTY = true;
  return stream;
}

async function waitForText(stream, pattern) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (pattern.test(stream.text())) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  throw new Error(`Timed out waiting for output matching ${pattern}`);
}

function localFixture(options = {}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "al-cli-local-"));
  const runtimeDir = path.join(tempDir, "runtime");
  const configPath = path.join(tempDir, "config.json");
  const output = captureStream();
  const errorOutput = captureStream();
  const commands = [];
  const resolvedImage = "public.ecr.aws/s8d9x7y7/answerlayer@sha256:abc123";
  const fixture = {
    tempDir,
    runtimeDir,
    configPath,
    output,
    errorOutput,
    commands,
    resolvedImage,
    psOutput: "",
    providerValidation: { verified: true },
    apiRequests: [],
    demoApi: {
      connections: [],
      savedQueries: [],
      semantic: Object.fromEntries(["entities", "relationships", "dimensions", "measures"].map(resource => [resource, []])),
    },
  };

  fixture.io = {
    env: { ANSWERLAYER_LOCAL_DIR: runtimeDir, ANSWERLAYER_CONFIG: configPath },
    stdin: readableStdin(),
    stdout: output,
    stderr: errorOutput,
    availableBytes: options.availableBytes ?? 10 * 1024 * 1024 * 1024,
    portIsAvailable: () => options.portIsAvailable ?? true,
    sleep: async () => {},
    fetch: async (url, init = {}) => {
      const requestUrl = new URL(String(url));
      if (requestUrl.pathname === "/readyz") return new Response(JSON.stringify({ status: "ready" }));
      assert.equal(init.headers["X-API-Key"], "al_local_secret");
      const method = init.method || "GET";
      const body = init.body ? JSON.parse(init.body) : undefined;
      fixture.apiRequests.push({ method, pathname: requestUrl.pathname, search: requestUrl.search, body });
      const json = data => new Response(JSON.stringify(data), {
        headers: { "content-type": "application/json" },
      });

      if (requestUrl.pathname === "/api/v1/auth/me") return json({ email: "local@answerlayer.test" });
      if (requestUrl.pathname === "/api/v1/connections/" && method === "GET") return json(fixture.demoApi.connections);
      if (requestUrl.pathname === "/api/v1/connections/" && method === "POST") {
        const connection = {
          id: "demo-connection-id",
          name: body.name,
          db_type: body.db_type,
          status: "active",
          config: {
            pg_host: body.config.host,
            pg_port: body.config.port,
            db_name: body.config.database_name,
            pg_username: body.config.username,
          },
        };
        fixture.demoApi.connections.push(connection);
        return json(connection);
      }
      const semanticMatch = requestUrl.pathname.match(/^\/api\/v1\/semantic\/(entities|relationships|dimensions|measures)$/);
      if (semanticMatch && method === "GET") {
        const resource = semanticMatch[1];
        return json({ [resource]: fixture.demoApi.semantic[resource] });
      }
      if (semanticMatch && method === "POST") {
        const resource = semanticMatch[1];
        const item = { id: `${resource}-${fixture.demoApi.semantic[resource].length + 1}`, ...body };
        fixture.demoApi.semantic[resource].push(item);
        return json(item);
      }
      if (requestUrl.pathname === "/api/v1/saved-queries" && method === "GET") {
        return json({ saved_queries: fixture.demoApi.savedQueries, total: fixture.demoApi.savedQueries.length });
      }
      if (requestUrl.pathname === "/api/v1/saved-queries" && method === "POST") {
        const item = { id: "demo-saved-query-id", ...body };
        fixture.demoApi.savedQueries.push(item);
        return json(item);
      }
      if (requestUrl.pathname === "/api/v1/query/demo-connection-id" && method === "POST") {
        assert.match(body.query, /FROM demo\.orders/);
        return json({
          columns: ["completed_order_count", "total_revenue"],
          rows: [[11, "12200.00"]],
          row_count: 1,
          total_rows: 1,
          execution_time_ms: 2,
        });
      }
      if (requestUrl.pathname === "/api/v1/inquiry/models" && method === "GET") {
        return json({
          default_model: "claude-sonnet-4-6",
          models: [{ id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" }],
        });
      }
      if (requestUrl.pathname === "/api/v1/inquiry/sessions" && method === "POST") {
        assert.equal(body.connection_id, "demo-connection-id");
        assert.equal(body.model, "claude-sonnet-4-6");
        assert.equal(body.use_semantic_layer, true);
        return json({ session_id: "quickstart-session-id" });
      }
      if (requestUrl.pathname === "/api/v1/inquiry/sessions/quickstart-session-id/sync" && method === "POST") {
        assert.equal(body.user_input, "How much completed revenue did we generate each month?");
        if (fixture.inquiryError) {
          return new Response(JSON.stringify({ detail: "model unavailable" }), {
            status: 503,
            headers: { "content-type": "application/json" },
          });
        }
        return json({
          turn_id: "quickstart-turn-id",
          final_response: "Completed revenue increased from January through March.",
          sql_queries: ["SELECT month, revenue FROM demo_monthly_revenue"],
        });
      }
      throw new Error(`Unexpected local fixture request: ${method} ${requestUrl}`);
    },
    runCommand(command, args, commandOptions) {
      commands.push([command, args, commandOptions]);
      if (args[0] === "version" && args.includes("--format")) {
        return { status: 0, stdout: `${options.dockerVersion || "27.3.1"}\n`, stderr: "" };
      }
      if (args[0] === "compose" && args[1] === "version" && args.includes("--short")) {
        return { status: 0, stdout: "2.32.4\n", stderr: "" };
      }
      if (args[0] === "info") return { status: 0, stdout: "linux/amd64\n", stderr: "" };
      if (args[0] === "image" && args[1] === "inspect") {
        return { status: 0, stdout: `${JSON.stringify([resolvedImage])}\n`, stderr: "" };
      }
      if (args.includes("ps") && args.includes("--format")) {
        return { status: 0, stdout: `${fixture.psOutput}\n`, stderr: "" };
      }
      if (args.includes("app.scripts.bootstrap_local")) {
        return {
          status: 0,
          stdout: "answerlayer init --base-url http://localhost:8000 --api-key al_local_secret\n",
          stderr: "",
        };
      }
      if (args.includes("psql") && (options.seedError || fixture.seedError)) {
        return { status: 1, stdout: "", stderr: options.seedError || fixture.seedError };
      }
      if (args.includes("-c") && args.some(value => String(value).includes("models.list(limit=1)"))) {
        if (fixture.providerTimeout) {
          return { status: null, stdout: "", stderr: "", error: { code: "ETIMEDOUT" } };
        }
        return {
          status: fixture.providerValidation.verified ? 0 : 1,
          stdout: `${JSON.stringify(fixture.providerValidation)}\n`,
          stderr: "",
        };
      }
      return { status: 0, stdout: "", stderr: "" };
    },
  };
  return fixture;
}

function countDemoCreateRequests(requests) {
  return Object.fromEntries(
    ["connections", "entities", "relationships", "dimensions", "measures", "saved-queries"].map(resource => {
      const pathName = resource === "connections"
        ? "/api/v1/connections/"
        : resource === "saved-queries"
          ? "/api/v1/saved-queries"
          : `/api/v1/semantic/${resource}`;
      return [resource, requests.filter(request => request.method === "POST" && request.pathname === pathName).length];
    }),
  );
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function captureStream() {
  let body = "";
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      body += chunk.toString();
      callback();
    },
  });
  stream.text = () => body;
  stream.clear = () => { body = ""; };
  return stream;
}
