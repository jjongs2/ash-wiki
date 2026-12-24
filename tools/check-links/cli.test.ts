import test, { describe } from "node:test"
import assert from "node:assert"
import { spawnSync } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { repoRoot } from "../repo"

// 검사기 CLI가 유일한 테스트 seam이다. 픽스처 폴더를 저장소 루트로 넣고 출력 줄과 종료 코드만 본다.
const here = path.dirname(fileURLToPath(import.meta.url))

function runChecker(fixture: string) {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", path.join(here, "cli.ts"), path.join(here, "fixtures", fixture)],
    { cwd: repoRoot, encoding: "utf8" },
  )
  const statuses: string[] = []
  const locations = new Map<string, string[]>()
  let current = ""
  for (const line of result.stdout.split("\n")) {
    const status = line.match(/^(OK|FAIL) +(\S+)/)
    if (status) {
      current = status[2]
      statuses.push(`${status[1]} ${current}`)
      locations.set(current, [])
      continue
    }
    const location = line.match(/^ +(\S+?(?::\d+)?): (.*)$/)
    if (location) locations.get(current)!.push(`${location[1]}: ${location[2]}`)
  }
  return { exitCode: result.status, statuses, locations }
}

const pass = runChecker("pass")
const violation = runChecker("violation")
const at = (check: string) => violation.locations.get(check) ?? []
const has = (check: string, location: string, text: string) =>
  assert.ok(
    at(check).some((line) => line.startsWith(`${location}: `) && line.includes(text)),
    `${check}에 ${location}의 "${text}"가 없다:\n${at(check).join("\n")}`,
  )

describe("check-links CLI", () => {
  test("통과 폴더는 검사가 OK이고 exit 0이다", () => {
    assert.deepStrictEqual(pass.statuses, ["OK links"])
    assert.strictEqual(pass.exitCode, 0)
  })

  test("위반 폴더는 검사가 FAIL이고 exit 1이다", () => {
    assert.deepStrictEqual(violation.statuses, ["FAIL links"])
    assert.strictEqual(violation.exitCode, 1)
  })

  test("없는 파일, 폴더, 그림, 절과 저장소 밖 링크를 잡는다", () => {
    has("links", "README.md:3", "없는 파일: docs/missing.md")
    has("links", "README.md:4", "docs/adr/0001-a.md에 없는 절")
    has("links", "README.md:5", "README.md에 없는 절")
    has("links", "README.md:6", "저장소 밖")
    has("links", "README.md:7", "없는 파일: docs/missing/")
    has("links", "README.md:8", "없는 파일: docs/missing.svg")
    assert.strictEqual(at("links").length, 6)
  })
})
