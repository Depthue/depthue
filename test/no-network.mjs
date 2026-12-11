/**
 * Preloaded with --import into every thread of the command line under test.
 * Any attempt to open a socket, resolve a name, make a request or start a
 * process is written to DEPTHUE_NET_LOG and then refused.
 */
import { appendFileSync } from "node:fs";
import net from "node:net";
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import child from "node:child_process";
import { isMainThread } from "node:worker_threads";

const log = process.env.DEPTHUE_NET_LOG;
const record = (what) => {
  if (log) appendFileSync(log, `${what}\n`);
  throw new Error(`blocked by the test: ${what}`);
};
if (log) appendFileSync(log, `loaded ${isMainThread ? "main" : "worker"}\n`);

net.Socket.prototype.connect = function () {
  record("net.connect");
};
net.connect = net.createConnection = () => record("net.createConnection");
tls.connect = () => record("tls.connect");
dns.lookup = () => record("dns.lookup");
dns.promises.lookup = async () => record("dns.promises.lookup");
http.request = http.get = () => record("http.request");
https.request = https.get = () => record("https.request");
for (const name of ["spawn", "exec", "execFile", "fork", "spawnSync", "execSync", "execFileSync"]) child[name] = () => record(`child_process.${name}`);
const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => {
  record(`fetch ${String(args[0]).slice(0, 80)}`);
  return realFetch(...args);
};
