import test from "node:test"
import assert from "node:assert/strict"
import { clamp } from "./math.js"

test("clamp honors upper bound", () => assert.equal(clamp(8, 1, 6), 6))
test("clamp keeps a value inside", () => assert.equal(clamp(3, 1, 6), 3))
