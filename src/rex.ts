import { execFile } from "node:child_process"
import { promisify } from "node:util"
import type { PaneInfo, Snapshot } from "./herdr"

const exec = promisify(execFile)

type Session = { session_id: string; label?: string }
type Block = { block_id: string; creator_name: string; placement: string }
type ProgramStatus = {
  id?: string
  state: string
  app?: string
  effective_app?: string
  title?: string
  updated_at?: string
  owner?: { pid?: number; name?: string }
}

function appName(record: ProgramStatus): string {
  return record.effective_app || record.app || record.owner?.name || "program"
}

export function rexPanes(
  sessionId: string,
  terminals: { block_id: string; records: ProgramStatus[] }[],
): PaneInfo[] {
  const statuses = new Map<string, ProgramStatus>()
  for (const { block_id, records } of terminals) {
    for (const record of records) {
      // Some integrations mirror the same named agent into multiple terminals.
      // The root summary adds no information if a child shows the same state.
      if (!record.id && records.some((child) =>
        child.id && record.owner?.pid !== undefined && child.owner?.pid === record.owner.pid &&
        child.state === record.state && appName(child) === appName(record),
      )) continue

      const key = record.id
        ? JSON.stringify([sessionId, appName(record), record.id])
        : JSON.stringify([sessionId, block_id])
      const previous = statuses.get(key)
      const previousTime = Date.parse(previous?.updated_at ?? "") || 0
      const recordTime = Date.parse(record.updated_at ?? "") || 0
      if (previousTime > recordTime) continue
      statuses.set(key, record)
    }
  }
  return Array.from(statuses, ([key, record]) => ({
    pane_id: key,
    workspace_id: sessionId,
    agent: appName(record),
    // Rex's unseen failures also need attention; the existing pixel has no
    // separate error color.
    agent_status: record.state === "error" ? "blocked" : record.state,
    terminal_title_stripped: record.title,
  }))
}

export async function rexSnapshot(timeoutMs: number): Promise<Snapshot> {
  async function read<T>(...args: string[]): Promise<T> {
    const { stdout } = await exec(process.env.REX_AWTRIX_BIN || "rex", [
      "--autostart=false", "--timeout", `${timeoutMs}ms`, ...args,
    ], { timeout: timeoutMs, killSignal: "SIGKILL" })
    return JSON.parse(stdout) as T
  }

  const { sessions } = await read<{ sessions: Session[] }>("ls", "--json")
  const panes: PaneInfo[] = []
  for (const session of sessions) {
    const scope = ["-s", session.session_id]
    const { blocks } = await read<{ blocks: Block[] }>("block", "ls", ...scope, "--json")
    const terminals = blocks.filter((block) =>
      block.creator_name === "com.superlogical.terminal" && block.placement === "placed",
    )
    const statuses: Parameters<typeof rexPanes>[1] = []
    // Bound CLI fan-out even when a session has many tabs.
    for (let offset = 0; offset < terminals.length; offset += 8) {
      const batch = await Promise.all(terminals.slice(offset, offset + 8).map(async (block) => {
        const { records } = await read<{ records: ProgramStatus[] }>(
          "block", "call", ...scope, "-b", block.block_id, "program_status",
        )
        return { block_id: block.block_id, records }
      }))
      statuses.push(...batch)
    }
    panes.push(...rexPanes(session.session_id, statuses))
  }

  return {
    panes,
    workspaces: sessions.map((session) => ({
      workspace_id: session.session_id,
      label: session.label || "",
    })),
  }
}
