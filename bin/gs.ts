#!/usr/bin/env node
import { main } from "../src/gs/cli.ts";

const code = await main(process.argv.slice(2), process.env, {
  stdout: (text) => void process.stdout.write(text),
  stderr: (text) => void process.stderr.write(text),
});
process.exitCode = code;
