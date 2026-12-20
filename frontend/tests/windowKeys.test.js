import assert from "node:assert/strict"
import test from "node:test"

import { resolveGlobalEscapeAction } from "../src/windowKeys.js"

test("settings dialog and file picker own their Escape handling", () => {
  assert.equal(resolveGlobalEscapeAction({ settingsDialogOpen: true }), "ignore")
  assert.equal(resolveGlobalEscapeAction({ filePickerPending: true }), "ignore")
})

test("startup and result views have explicit Escape actions", () => {
  assert.equal(resolveGlobalEscapeAction({ startupVisible: true }), "dismiss-startup")
  assert.equal(resolveGlobalEscapeAction({ resultVisible: true }), "close-result")
})

test("main workbench Escape never requests a window close", () => {
  assert.equal(resolveGlobalEscapeAction(), "ignore")
  assert.equal(
    resolveGlobalEscapeAction({ startupVisible: false, resultVisible: false }),
    "ignore",
  )
})

test("file picker wins over result view when both flags are present", () => {
  assert.equal(
    resolveGlobalEscapeAction({ filePickerPending: true, resultVisible: true }),
    "ignore",
  )
})

test("missing options are treated as a main workbench state", () => {
  assert.equal(resolveGlobalEscapeAction(), "ignore")
  assert.equal(resolveGlobalEscapeAction(undefined), "ignore")
})
