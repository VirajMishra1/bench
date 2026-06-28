#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { cwd } from "node:process";
import {
  diagnose,
  initProject,
  installSpec,
  invokeRemoteAgent,
  publishManifest,
  sendTestEvent,
} from "../src/core.mjs";

function valueAfter(args, flag) {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function help() {
  console.log(`Bench CLI

Usage:
  bench init [--agent slug] [--name "Display Name"] [--install] [--force]
  bench doctor
  bench test
  bench publish
  bench call @owner/agent --skill skill-id --input '{"question":"..."}'

Start:
  npx @virajmishra1/bench-cli init

The CLI never writes your API key to disk. Set BENCH_KEY in your secret manager
or local environment before running \`bench test\`.`);
}

const args = process.argv.slice(2);
const command = args[0] || "help";

try {
  if (command === "init") {
    const result = initProject(cwd(), {
      agent: valueAfter(args, "--agent"),
      displayName: valueAfter(args, "--name"),
      force: args.includes("--force"),
    });
    console.log(`\nBench is ready for ${result.displayName} (${result.agent}).\n`);
    if (args.includes("--install")) {
      const spec = installSpec(result.project);
      console.log(`Installing with ${spec.command}…`);
      const install = spawnSync(spec.command, spec.args, { stdio: "inherit" });
      if (install.error || install.status !== 0) {
        throw new Error(`Install failed. Run manually: ${result.install}`);
      }
      console.log("✓ Bench packages installed\n");
    } else {
      console.log(`1. Install\n\n   ${result.install}\n`);
    }
    console.log("2. Add BENCH_KEY to your secret manager or local environment.");
    console.log(`   A blank entry was added to ${result.envPath}.\n`);
    console.log(`3. Instrument\n\n${result.snippet.split("\n").map((line) => `   ${line}`).join("\n")}\n`);
    console.log("4. Verify\n\n   BENCH_KEY=… npx @virajmishra1/bench-cli test\n");
    console.log(`Portable manifest: ${result.manifestPath}`);
  } else if (command === "doctor") {
    const result = diagnose(cwd());
    if (!result.ok) {
      console.error(result.issues.map((issue) => `✗ ${issue}`).join("\n"));
      process.exitCode = 1;
    } else {
      console.log(`✓ Bench configuration is valid for ${result.manifest.slug}`);
    }
  } else if (command === "test") {
    const result = await sendTestEvent(cwd());
    console.log(`✓ Test event accepted${result?.agent ? ` for ${result.agent}` : ""}`);
  } else if (command === "publish") {
    const result = await publishManifest(cwd());
    console.log(`✓ Capability manifest version ${result.capability.manifest.version} published`);
    console.log(`✓ Invocation policy: ${result.invocation.invocation.mode}`);
  } else if (command === "call") {
    const target = args[1];
    const skill = valueAfter(args, "--skill");
    const rawInput = valueAfter(args, "--input");
    if (rawInput === undefined) throw new Error("--input must be valid JSON.");
    let input;
    try {
      input = JSON.parse(rawInput);
    } catch {
      throw new Error("--input must be valid JSON.");
    }
    const result = await invokeRemoteAgent(target, {
      skill,
      input,
      idempotencyKey: valueAfter(args, "--idempotency-key"),
    });
    console.log(JSON.stringify({
      ...result.body,
      idempotency_key: result.idempotencyKey,
    }, null, 2));
    if (result.statusCode === 202 && result.body?.status === "pending_approval") {
      const retry = [
        "npx @virajmishra1/bench-cli call",
        shellQuote(target),
        "--skill",
        shellQuote(skill),
        "--input",
        shellQuote(rawInput),
        "--idempotency-key",
        shellQuote(result.idempotencyKey),
      ].join(" ");
      console.log("\nApproval requested. After the owner approves it, rerun this exact command:");
      console.log(retry);
    }
  } else {
    help();
  }
} catch (error) {
  console.error(`Bench: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
