import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { generateKeyPairSync } from "node:crypto";
import { utils } from "ssh2";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    pgUrl: string;
    sftpPort: number;
    sftpContainer: string;
    sshPrivateKey: string;
  }
}

const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim();
const freePort = () => new Promise<number>((resolve, reject) => {
  const server = createServer();
  server.listen(0, "127.0.0.1", () => { const { port } = server.address() as { port: number }; server.close(() => resolve(port)); });
  server.on("error", reject);
});
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export default async function setup(project: TestProject) {
  const containers: string[] = [];
  const pgPort = await freePort();
  const sftpPort = await freePort();

  const keys = utils.generateKeyPairSync("ed25519");
  const dir = mkdtempSync(join(tmpdir(), "heapstash-test-"));
  writeFileSync(join(dir, "id.pub"), keys.public);

  containers.push(docker("run", "-d", "--rm", "-p", `127.0.0.1:${pgPort}:5432`, "-e", "POSTGRES_PASSWORD=test", "-e", "POSTGRES_DB=postgres", "postgres:17-alpine"));
  containers.push(docker("run", "-d", "--rm", "-p", `127.0.0.1:${sftpPort}:22`, "-v", `${join(dir, "id.pub").replace(/\\/g, "/")}:/home/user/.ssh/keys/id.pub:ro`, "atmoz/sftp:alpine", "user:pass:::upload"));

  const pgUrl = `postgres://postgres:test@127.0.0.1:${pgPort}/postgres`;
  for (let attempt = 0; ; attempt++) {
    const client = new Client({ connectionString: pgUrl });
    try { await client.connect(); await client.query("SELECT 1"); await client.end(); break; }
    catch { await client.end().catch(() => undefined); if (attempt > 60) throw new Error("Postgres did not start"); await sleep(1000); }
  }
  for (let attempt = 0; ; attempt++) {
    try { docker("exec", containers[1], "sh", "-c", "test -f /etc/ssh/ssh_host_ed25519_key && pgrep sshd"); break; }
    catch { if (attempt > 60) throw new Error("SFTP server did not start"); await sleep(1000); }
  }
  // Tests probe host keys and disconnect before authenticating, which OpenSSH >= 9.8 penalises per source address.
  try {
    docker("exec", containers[1], "sh", "-c", "cp /etc/ssh/sshd_config /tmp/sshd_config.bak && echo 'PerSourcePenalties no' >> /etc/ssh/sshd_config && (/usr/sbin/sshd -t && kill -HUP $(pgrep -o sshd) || cp /tmp/sshd_config.bak /etc/ssh/sshd_config)");
  } catch { /* older sshd without the option */ }
  await sleep(1000);

  project.provide("pgUrl", pgUrl);
  project.provide("sftpPort", sftpPort);
  project.provide("sftpContainer", containers[1]);
  project.provide("sshPrivateKey", keys.private);

  return async () => { for (const id of containers) { try { docker("rm", "-f", id); } catch { /* already gone */ } } };
}
