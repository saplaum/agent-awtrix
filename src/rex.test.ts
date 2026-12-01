import { expect, test } from "bun:test"
import { rexPanes } from "./rex"
import { summarize } from "./state"

test("counts mirrored Rex sessions once and uses the latest named status", () => {
  const working = {
    id: "agent-1",
    effective_app: "opencode",
    state: "working",
    title: "Work",
    updated_at: "2026-11-30T12:00:00Z",
    owner: { pid: 123 },
  }
  const blocked = {
    ...working,
    state: "blocked",
    updated_at: "2026-11-30T12:00:01Z",
    owner: { pid: 456 },
  }
  const panes = rexPanes("session", [
    { block_id: "one", records: [{ ...blocked, id: undefined }, blocked] },
    { block_id: "two", records: [{ ...working, id: undefined, title: undefined }, working] },
    { block_id: "three", records: [{ app: "claude", state: "done" }] },
    { block_id: "shell", records: [] },
  ])
  expect(summarize(panes)).toEqual({
    state: "blocked",
    counts: { blocked: 1, working: 0, done: 1, idle: 0 },
    agents: 2,
  })
  expect(panes[0]).toMatchObject({ workspace_id: "session", terminal_title_stripped: "Work" })
})
