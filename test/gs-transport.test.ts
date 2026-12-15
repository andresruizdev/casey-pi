import { test } from "node:test";
import assert from "node:assert/strict";
import { createTransport, validateId, GsError, EXIT } from "../src/gs/transport.ts";
import { makeFakeEnv, FAKE_SERVER, FAKE_SSH } from "./fixtures/gs-env.ts";

const SESSIONS = [{ id: "0123456789abcdef", state: "idle", title: "T", cwd: "/w" }];
const localBin = `${process.execPath} ${FAKE_SERVER}`;

test("validateId accepts hex and dashes only", () => {
  assert.equal(validateId("0123456789abcdef"), "0123456789abcdef");
  assert.equal(validateId("abc-123-DEF"), "abc-123-DEF");
  for (const bad of ["", "abc def", "abc;rm -rf /", "$(id)", "a`b`", "../x", "abc\n", "xyz", "-abc"]) {
    assert.throws(() => validateId(bad), (e: any) => e instanceof GsError && e.code === EXIT.NOT_FOUND, bad);
  }
});

test("local command line: GS_SERVER_BIN words, then list --json / rpc <id>", () => {
  const t = createTransport({ serverBin: "node /x/fake.ts" });
  assert.deepEqual(t.commandLine(["list", "--json"]), { command: "node", args: ["/x/fake.ts", "list", "--json"] });
  assert.deepEqual(t.commandLine(["rpc", "ab12"]), { command: "node", args: ["/x/fake.ts", "rpc", "ab12"] });
});

test("local default server binary is gentle-shell-server", () => {
  const t = createTransport({});
  assert.deepEqual(t.commandLine(["list", "--json"]), { command: "gentle-shell-server", args: ["list", "--json"] });
});

test("ssh command line has the exact hardened option order and no sh -c", (t0) => {
  const t = createTransport({ host: "box", port: 443, identityFile: "/k/id", sshBin: "ssh" });
  t0.after(() => t.close());
  const { command, args } = t.commandLine(["rpc", "ab12"]);
  assert.equal(command, "ssh");
  const controlPath = args.find((a) => a.startsWith("ControlPath="))!;
  assert.ok(controlPath);
  assert.deepEqual(args, [
    "-T", "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes",
    "-p", "443", "-i", "/k/id",
    "-o", "ControlMaster=auto", "-o", controlPath, "-o", "ControlPersist=60",
    "box", "gentle-shell-server", "rpc", "ab12",
  ]);
  assert.ok(!args.includes("sh") && !args.includes("-c"));
  // same master for every step of one invocation
  assert.equal(t.commandLine(["list", "--json"]).args.find((a) => a.startsWith("ControlPath=")), controlPath);
});

test("ssh without port/key omits -p and -i", (t0) => {
  const t = createTransport({ host: "box", sshBin: "ssh" });
  t0.after(() => t.close());
  const { args } = t.commandLine(["list", "--json"]);
  assert.ok(!args.includes("-p") && !args.includes("-i"));
  assert.deepEqual(args.slice(-3), ["gentle-shell-server", "list", "--json"]);
});

test("a host that looks like an option is a usage error", () => {
  assert.throws(() => createTransport({ host: "-oProxyCommand=x" }), (e: any) => e instanceof GsError && e.code === EXIT.USAGE);
});

test("rpc rejects an invalid id before building any command", () => {
  const t = createTransport({ serverBin: localBin });
  assert.throws(() => t.rpc("a;b"), (e: any) => e instanceof GsError && e.code === EXIT.NOT_FOUND);
});

test("list() returns the server stdout", async () => {
  const f = makeFakeEnv({ sessions: SESSIONS });
  try {
    Object.assign(process.env, f.env);
    const t = createTransport({ serverBin: localBin });
    assert.deepEqual(JSON.parse(await t.list()), SESSIONS);
    await t.close();
  } finally {
    f.cleanup();
  }
});

test("spawn failure maps to exit code 3", async () => {
  const t = createTransport({ serverBin: "/nonexistent/gentle-shell-server" });
  await assert.rejects(t.list(), (e: any) => e instanceof GsError && e.code === EXIT.SERVER);
});

test("non-zero exit / denial maps to exit code 3 with stderr", async () => {
  const f = makeFakeEnv({ listExit: 77, listStderr: "denied by wrapper\n" });
  try {
    Object.assign(process.env, f.env);
    const t = createTransport({ serverBin: localBin });
    await assert.rejects(t.list(), (e: any) => e instanceof GsError && e.code === EXIT.SERVER && /denied by wrapper/.test(e.message));
  } finally {
    f.cleanup();
  }
});

test("ssh transport: one shared master, closed with ssh -O exit", async () => {
  const f = makeFakeEnv({ sessions: SESSIONS });
  try {
    Object.assign(process.env, f.env);
    const t = createTransport({ host: "box", port: 443, identityFile: "/k/id", sshBin: FAKE_SSH });
    await t.list();
    await t.list();
    await t.close();
    const ssh = f.log().filter((r) => r.kind === "ssh").map((r) => r.argv as string[]);
    assert.equal(ssh.length, 3);
    const paths = new Set(ssh.map((a) => a.find((x) => x.startsWith("ControlPath="))));
    assert.equal(paths.size, 1);
    const exit = ssh[2]!;
    assert.deepEqual(exit.slice(0, 2), ["-O", "exit"]);
    assert.equal(exit.at(-1), "box");
    // only the allowed server commands ran remotely
    const argv = f.log().filter((r) => r.kind === "argv").map((r) => r.argv.join(" "));
    assert.deepEqual(argv, ["list --json", "list --json"]);
  } finally {
    f.cleanup();
  }
});

test("close() without ssh use does not run ssh", async () => {
  const f = makeFakeEnv({});
  try {
    Object.assign(process.env, f.env);
    const t = createTransport({ host: "box", sshBin: FAKE_SSH });
    await t.close();
    assert.equal(f.log().length, 0);
  } finally {
    f.cleanup();
  }
});
