import { execFile } from "node:child_process"
import { promisify } from "node:util"
import type { PaneInfo, Snapshot } from "./herdr"

const exec = promisify(execFile)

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
  for (const { block_id, records: rawRecords } of terminals) {
    const records = Array.from(rawRecords ?? [])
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

// `rex do` reuses one CLI process and connection for the entire snapshot.
const SNAPSHOT_SCRIPT = `
local terminal = "com.superlogical.terminal"
local listing = assert(rex.call("session.list"))
local sessions = {}
for _, session in ipairs(listing.sessions or {}) do
  local id = session.session_id
  local blocks = assert(rex.call("session.list_blocks", {session_id = id}))
  local terminals = {}
  for _, block in ipairs(blocks.blocks or {}) do
    if block.creator_name == terminal and block.placement == "placed" then
      local status = assert(rex.block.call(terminal, "program_status", {
        session_id = id, block_id = block.block_id
      }))
      table.insert(terminals, {block_id = block.block_id, records = status.records})
    end
  end
  table.insert(sessions, {session_id = id, label = session.label, terminals = terminals})
end
return {sessions = sessions}
`

export async function rexSnapshot(timeoutMs: number): Promise<Snapshot> {
  const { stdout } = await exec(process.env.REX_AWTRIX_BIN || "rex", [
    "--autostart=false", "--timeout", `${timeoutMs}ms`, "do", "--json", "-e", SNAPSHOT_SCRIPT,
  ], { timeout: timeoutMs, killSignal: "SIGKILL" })
  const { sessions } = JSON.parse(stdout) as { sessions: {
    session_id: string
    label?: string
    terminals: Parameters<typeof rexPanes>[1]
  }[] }

  return {
    // Rex Lua serializes empty tables as objects rather than arrays.
    panes: Array.from(sessions ?? []).flatMap((session) =>
      rexPanes(session.session_id, Array.from(session.terminals ?? [])),
    ),
    workspaces: Array.from(sessions ?? []).map((session) => ({
      workspace_id: session.session_id,
      label: session.label || "",
    })),
  }
}
