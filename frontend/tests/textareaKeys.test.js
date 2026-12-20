import assert from "node:assert/strict"
import test from "node:test"

import { resolveTextareaEnterAction } from "../src/textareaKeys.js"

function enter(overrides = {}) {
  return {
    key: "Enter",
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    isComposing: false,
    keyCode: 13,
    ...overrides,
  }
}

test("plain Enter translates", () => {
  assert.equal(resolveTextareaEnterAction(enter()), "translate")
})

test("Ctrl/Cmd+Enter inserts a newline", () => {
  assert.equal(resolveTextareaEnterAction(enter({ ctrlKey: true })), "newline")
  assert.equal(resolveTextareaEnterAction(enter({ metaKey: true })), "newline")
})

test("Shift/Alt+Enter keeps native newline behavior", () => {
  assert.equal(resolveTextareaEnterAction(enter({ shiftKey: true })), "native")
  assert.equal(resolveTextareaEnterAction(enter({ altKey: true })), "native")
})

test("IME composition does not submit", () => {
  assert.equal(resolveTextareaEnterAction(enter({ isComposing: true })), "native")
  assert.equal(resolveTextareaEnterAction(enter({ keyCode: 229 })), "native")
})

test("non-Enter keys are left to the browser", () => {
  assert.equal(resolveTextareaEnterAction(enter({ key: "a" })), "native")
  assert.equal(resolveTextareaEnterAction(null), "native")
})
