import type { FastifyRequest } from "fastify";
import type { Pool } from "pg";

export type AuditEntry = {
  userId?: string | null;
  username?: string | null;
  connectionId?: string | null;
  connectionName?: string | null;
  action: string;
  path?: string | null;
  destPath?: string | null;
  result: "success" | "failed" | "denied";
  detail?: string | null;
  ip?: string | null;
};

export async function audit(pool: Pool, entry: AuditEntry): Promise<void> {
  try {
    await pool.query(
      `INSERT INTO audit_log(user_id,username,connection_id,connection_name,action,path,dest_path,result,detail,ip)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [entry.userId ?? null, entry.username ?? null, entry.connectionId ?? null, entry.connectionName ?? null, entry.action,
        entry.path ?? null, entry.destPath ?? null, entry.result, entry.detail ?? null, entry.ip ?? null]);
  } catch (error) {
    console.error("audit write failed", error);
  }
}

export function actor(request: FastifyRequest) {
  return { userId: request.user?.id ?? null, username: request.user?.username ?? null, ip: request.ip };
}
