import test, { describe } from "node:test"
import assert from "node:assert"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import YAML from "yaml"

// CLI가 테스트 seam이다. PATH에 가짜 `gh`(fake-gh.ts)를 두고, workflow처럼 `node`로 바로 돌려(타입 제거만)
// 출력, 종료 코드, gh에 넘긴 인자를 본다.
const here = path.dirname(fileURLToPath(import.meta.url))

const repo = "jjongs2/ash-wiki"
const api = `repos/${repo}`
const sha = "a".repeat(40)
const mergeSha = "b".repeat(40)
const baseSha = "d".repeat(40)

const mergeCall = `PUT ${api}/pulls/7/merge`
const dispatchCall = `POST ${api}/actions/workflows/ci.yml/dispatches`
const deleteCall = (branch: string) => `DELETE ${api}/git/refs/heads/${branch}`
const pullRead = `GET ${api}/pulls/7`
const pullList = `GET ${api}/commits/${sha}/pulls?per_page=100`
const runsRead = `GET ${api}/actions/runs?head_sha=${sha}&event=pull_request&per_page=100`
const checksRead = `GET ${api}/commits/${sha}/check-runs?check_name=Cloudflare%20Pages&filter=all&per_page=100`
const filesRead = (page: number) => `GET ${api}/pulls/7/files?per_page=100&page=${page}`
const eventsRead = `GET ${api}/issues/7/events?per_page=100&page=1`
const packageRead = (ref: string) => `GET ${api}/contents/package.json?ref=${ref}`
const mainRead = `GET ${api}/git/ref/heads/main`
const mainRunsRead = `GET ${api}/actions/workflows/ci.yml/runs?head_sha=${mergeSha}&per_page=1`

interface Answer {
  body?: unknown
  error?: string
}

const pull = (changes: object = {}) => ({
  number: 7,
  state: "open",
  draft: false,
  merged: false,
  merge_commit_sha: mergeSha,
  changed_files: 1,
  title: "content: $(id) `id` ${{ github.token }}",
  user: { login: "jjongs2" },
  labels: [{ name: "자동 병합" }],
  head: { ref: "content/news", sha, repo: { full_name: repo } },
  base: { ref: "main", sha: baseSha },
  ...changes,
})
const head = (changes: object) => ({
  head: { ref: "content/news", sha, repo: { full_name: repo }, ...changes },
})
const merged = pull({ state: "closed", merged: true })

const ciRun = (changes: object = {}) => ({
  id: 1,
  path: ".github/workflows/ci.yml",
  event: "pull_request",
  head_sha: sha,
  head_repository: { full_name: repo },
  status: "completed",
  conclusion: "success",
  created_at: "2026-12-10T06:00:00Z",
  ...changes,
})
const runs = (...list: object[]) => [{ body: { total_count: list.length, workflow_runs: list } }]

const preview = (changes: object = {}) => ({
  id: 1,
  name: "Cloudflare Pages",
  app: { slug: "cloudflare-workers-and-pages" },
  status: "completed",
  conclusion: "success",
  ...changes,
})
const checks = (...list: object[]) => [{ body: { total_count: list.length, check_runs: list } }]

const labeled = (created_at: string, name = "자동 병합", login = "jjongs2") => ({
  event: "labeled",
  label: { name },
  actor: { login },
  created_at,
})

const file = (filename: string, previous_filename?: string) => ({
  filename,
  previous_filename,
  status: previous_filename ? "renamed" : "modified",
})
const many = (count: number) => Array.from({ length: count }, (_, i) => file(`content/${i}.md`))

// 조건이 모두 맞는 PR. 시험마다 어긋날 것만 덮어쓴다.
const ready = (changes: object = {}): Record<string, Answer[]> => ({
  [pullList]: [{ body: [pull(changes)] }],
  [pullRead]: [{ body: pull(changes) }],
  [runsRead]: runs(ciRun()),
  [filesRead(1)]: [{ body: [file("content/a.md")] }],
  [eventsRead]: [{ body: [labeled("2026-12-10T06:00:01Z")] }],
  [mergeCall]: [{ body: { merged: true } }],
  [dispatchCall]: [{}],
  [deleteCall("content/news")]: [{}],
})

const dependabot = {
  user: { login: "dependabot[bot]" },
  ...head({ ref: "dependabot/npm_and_yarn/ws-8.23.0" }),
}
const dependabotReady = (): Record<string, Answer[]> => ({
  ...ready(dependabot),
  [checksRead]: checks(preview()),
  [deleteCall("dependabot/npm_and_yarn/ws-8.23.0")]: [{}],
})

function run(routes: Record<string, Answer[]>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ash-wiki-auto-merge-"))
  try {
    fs.writeFileSync(path.join(dir, "routes.json"), JSON.stringify(routes))
    fs.writeFileSync(
      path.join(dir, "gh"),
      `#!/bin/sh\nexec "${process.execPath}" "${path.join(here, "fake-gh.ts")}" "$@"\n`,
      { mode: 0o755 },
    )
    const result = spawnSync(process.execPath, [path.join(here, "cli.ts")], {
      encoding: "utf8",
      timeout: 30_000,
      env: {
        PATH: `${dir}${path.delimiter}${process.env.PATH}`,
        FAKE_GH_DIR: dir,
        GITHUB_REPOSITORY: repo,
        HEAD_SHA: sha,
        AUTO_MERGE_RETRY_MS: "0",
      },
    })
    const log = path.join(dir, "calls.jsonl")
    const args: string[][] = fs.existsSync(log)
      ? fs
          .readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : []
    const calls = args.map((a) => `${a[2]} ${a[3]}`)
    return {
      status: result.status,
      output: result.stdout + result.stderr,
      args,
      calls,
      writes: calls.filter((call) => !call.startsWith("GET ")),
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

// 머지하지 않으면 아무것도 쓰지 않아야 한다. 가짜 gh가 모르는 경로로 멈춘 것이 아닌지도 본다.
function refuses(routes: Record<string, Answer[]>, reason: RegExp, status = 0) {
  const result = run(routes)
  assert.match(result.output, reason)
  assert.doesNotMatch(result.output, /모르는 경로/)
  assert.deepStrictEqual(result.writes, [], result.output)
  assert.strictEqual(result.status, status, result.output)
}

function merges(routes: Record<string, Answer[]>) {
  const result = run(routes)
  assert.strictEqual(result.status, 0, result.output)
  assert.ok(result.writes.includes(mergeCall), result.output)
  return result
}

describe("머지 조건", { concurrency: true }, () => {
  test("모두 맞으면 sha를 넘겨 squash 머지하고, CI를 부른 뒤 브랜치를 지운다", () => {
    const result = merges(ready())
    assert.deepStrictEqual(result.writes, [mergeCall, dispatchCall, deleteCall("content/news")])
    const argsOf = (call: string) => result.args[result.calls.indexOf(call)]
    assert.deepStrictEqual(argsOf(mergeCall), [
      "api",
      "--method",
      "PUT",
      `${api}/pulls/7/merge`,
      "-f",
      "merge_method=squash",
      "-f",
      `sha=${sha}`,
    ])
    assert.deepStrictEqual(argsOf(dispatchCall).slice(4), ["-f", "ref=main"])
  })

  test("Dependabot PR은 미리보기가 성공하면 머지한다", () => {
    merges(dependabotReady())
  })

  const pulls: [string, object, RegExp][] = [
    ["1. 다른 저장소의 브랜치", head({ repo: { full_name: "other/ash-wiki" } }), /저장소의 브랜치/],
    ["1. 지워진 fork", head({ repo: null }), /저장소의 브랜치/],
    ["1. main이 아닌 base", { base: { ref: "dev", sha: baseSha } }, /main으로/],
    ["1. 초안", { draft: true }, /초안/],
    ["2. 라벨 없음", { labels: [] }, /라벨이 없다/],
    [
      "2. ready-for-human",
      { labels: [{ name: "자동 병합" }, { name: "ready-for-human" }] },
      /ready-for-human/,
    ],
    ["3. 다른 사람이 연 PR", { user: { login: "stranger" } }, /연 사람/],
  ]
  for (const [name, changes, reason] of pulls) test(name, () => refuses(ready(changes), reason))

  test("1. 읽는 사이에 닫혔거나 head가 옮겨 가면 머지하지 않는다", () => {
    refuses({ ...ready(), [pullRead]: [{ body: pull({ state: "closed" }) }] }, /열린 PR이 아니다/)
    refuses({ ...ready(), [pullRead]: [{ body: pull(head({ sha: mergeSha })) }] }, /head가/)
  })

  test("SHA가 head인 PR이 없으면 조용히 끝난다", () => {
    const other = pull(head({ sha: mergeSha }))
    refuses({ [pullList]: [{ body: [other] }] }, /PR이 없다/)
  })

  const ci: [string, Answer[]][] = [
    ["실행 없음", runs()],
    ["실패", runs(ciRun({ conclusion: "failure" }))],
    ["도는 중", runs(ciRun({ status: "in_progress", conclusion: null }))],
    [
      "앞 실행은 성공, 가장 최근 것은 대기 중",
      runs(
        ciRun(),
        ciRun({ id: 2, status: "queued", conclusion: null, created_at: "2026-12-10T07:00:00Z" }),
      ),
    ],
    ["다른 workflow", runs(ciRun({ path: ".github/workflows/fake.yml" }))],
    ["pull_request가 아닌 이벤트", runs(ciRun({ event: "push" }))],
    ["fork의 실행", runs(ciRun({ head_repository: { full_name: "other/ash-wiki" } }))],
  ]
  for (const [name, answer] of ci)
    test(`4. CI: ${name}`, () => refuses({ ...ready(), [runsRead]: answer }, /CI 실행이 성공/))

  const previews: [string, Answer[]][] = [
    ["검사 없음", checks()],
    ["실패", checks(preview({ conclusion: "failure" }))],
    ["도는 중", checks(preview(), preview({ id: 2, status: "in_progress", conclusion: null }))],
    ["다른 app", checks(preview({ app: { slug: "github-actions" } }))],
  ]
  for (const [name, answer] of previews)
    test(`4. Dependabot 미리보기: ${name}`, () =>
      refuses({ ...dependabotReady(), [checksRead]: answer }, /Cloudflare Pages 검사/))

  const blocked = [
    "CLAUDE.md",
    "content/deep/CLAUDE.md",
    "a/AGENTS.md",
    ".mcp.json",
    "a/.mcp.json",
    ".claude/settings.json",
    ".claude/skills/wiki-news/SKILL.md",
    "a/.claude/skills/wiki-news/outlets.md",
    ".claude",
    ".github/workflows/ci.yml",
    ".workforce/autopilot.md",
    "docs/agents/domain.md",
    "tools/auto-merge/cli.ts",
    "tools/check-content/cli.ts",
    "tools/check-new/x.ts",
    "CONTRIBUTING.md",
    "ticket-runner.json",
    "CLAUDE.local.md",
    "content/deep/CLAUDE.local.md",
    ".node-version",
    ".npmrc",
    ".prettierignore",
    ".prettierrc",
    "tsconfig.json",
    "tools/repo.ts",
    "tools/edition-status/cli.ts",
    "tools/edition-status/coverage.ts",
  ]
  for (const name of blocked)
    test(`5. 막는 파일 ${name}은 job을 실패로 끝낸다`, () =>
      refuses({ ...ready(), [filesRead(1)]: [{ body: [file(name)] }] }, /막는 파일/, 1))

  test("5. 옛 이름이 막는 파일이면 머지하지 않는다", () => {
    const renamed = file("docs/moved.md", "docs/agents/domain.md")
    refuses({ ...ready(), [filesRead(1)]: [{ body: [renamed] }] }, /막는 파일/, 1)
  })

  test("5. 소식 매체 목록과 막는 이름을 닮은 파일은 된다", () => {
    const names = [
      ".claude/skills/wiki-news/outlets.md",
      "content/package.json.md",
      "tools/check.ts",
      "tools/checks/a.ts",
      "docs/CONTRIBUTING.md",
      "tools/edition-status/issues.ts",
      "plugins/graph/package.json",
    ]
    merges({
      ...ready({ changed_files: names.length }),
      [filesRead(1)]: [{ body: names.map((name) => file(name)) }],
    })
  })

  const manifest = {
    name: "wiki",
    scripts: { check: "npm test" },
    dependencies: { ws: "^8.22.0", diff: "~9.0.0" },
    devDependencies: { tsx: ">=4.21.0 <5" },
  }
  const contents = (json: object) => [
    { body: { content: Buffer.from(JSON.stringify(json)).toString("base64") } },
  ]
  const changingPackage = (after: object, author = "jjongs2"): Record<string, Answer[]> => ({
    ...ready({ user: { login: author } }),
    [filesRead(1)]: [{ body: [file("package.json")] }],
    [packageRead(baseSha)]: contents(manifest),
    [packageRead(sha)]: contents(after),
  })
  const withDependencies = (dependencies: object) => ({ ...manifest, dependencies })

  for (const author of ["jjongs2", "dependabot[bot]"]) {
    test(`5. ${author}의 PR에서 버전 값만 바뀐 package.json은 머지한다`, () => {
      const values = ["^8.23.0", "~8.0.0", ">=8.1.0 || ^9.0.0-rc.1", "8.0.0 - 9.0.0", "8.23.0"]
      for (const ws of values)
        merges(
          changingPackage(
            {
              devDependencies: manifest.devDependencies,
              dependencies: { diff: "~9.0.0", ws },
              scripts: manifest.scripts,
              name: "wiki",
            },
            author,
          ),
        )
    })
    test(`5. ${author}의 PR에서 scripts를 바꾸면 job이 실패한다`, () =>
      refuses(
        changingPackage({ ...manifest, scripts: { check: "true" } }, author),
        /막는 파일이 있다: "package.json"/,
        1,
      ))
  }

  const refused: [string, object][] = [
    ["git", withDependencies({ ws: "git+https://example.com/ws.git", diff: "~9.0.0" })],
    ["GitHub 약식", withDependencies({ ws: "other/ws", diff: "~9.0.0" })],
    ["file", withDependencies({ ws: "file:./ws", diff: "~9.0.0" })],
    ["npm alias", withDependencies({ ws: "npm:other@1.0.0", diff: "~9.0.0" })],
    ["URL", withDependencies({ ws: "https://example.com/ws.tgz", diff: "~9.0.0" })],
    ["dist-tag", withDependencies({ ws: "latest", diff: "~9.0.0" })],
    ["이름 추가", withDependencies({ ...manifest.dependencies, evil: "1.0.0" })],
    ["이름 삭제", withDependencies({ ws: "^8.22.0" })],
    ["이름 바꿈", withDependencies({ wss: "^8.22.0", diff: "~9.0.0" })],
    ["절 삭제", { ...manifest, devDependencies: undefined }],
    ["다른 키 추가", { ...manifest, overrides: { ws: "1.0.0" } }],
  ]
  for (const [name, after] of refused)
    test(`5. package.json: ${name}은 막는다`, () => refuses(changingPackage(after), /막는 파일/, 1))

  test("5. package.json의 이름을 바꾸거나 파일 종류를 바꾸면 막는다", () => {
    for (const entry of [
      file("old.json", "package.json"),
      { ...file("package.json"), status: "changed" },
    ])
      refuses({ ...ready(), [filesRead(1)]: [{ body: [entry] }] }, /막는 파일/, 1)
  })

  test("5. package.json 내용을 읽지 못하면 머지하지 않는다", () => {
    const routes = changingPackage(manifest)
    routes[packageRead(sha)] = [{ error: "gh: Not Found (HTTP 404)" }]
    refuses(routes, /HTTP 404/, 1)
  })

  test("6. 마지막으로 붙인 사람이 저장소 소유자가 아니면 머지하지 않는다", () => {
    const events = [
      labeled("2026-12-10T06:30:00Z"),
      labeled("2026-12-10T07:00:00Z", "자동 병합", "stranger"),
    ]
    refuses({ ...ready(), [eventsRead]: [{ body: events }] }, /소유자가 붙이지/)
  })

  test("머지 직전에 다시 읽어 조건이 어긋났으면 머지하지 않고 0으로 끝낸다", () => {
    for (const [changes, reason] of [
      [{ labels: [] }, /라벨이 없다/],
      [{ draft: true }, /초안/],
      [{ state: "closed" }, /열린 PR이 아니다/],
    ] as const)
      refuses({ ...ready(), [pullRead]: [{ body: pull() }, { body: pull(changes) }] }, reason)
  })

  test("5. 100개를 넘으면 페이지를 넘겨 뒤쪽의 막는 파일을 찾는다", () => {
    refuses(
      {
        ...ready({ changed_files: 101 }),
        [filesRead(1)]: [{ body: many(100) }],
        [filesRead(2)]: [{ body: [file("CLAUDE.md")] }],
      },
      /막는 파일이 있다: "CLAUDE.md"/,
      1,
    )
  })

  test("5. 100개를 넘어도 모두 받고 막는 파일이 없으면 머지한다", () => {
    // patch가 실린 응답은 1MB를 넘는다.
    const big = many(100).map((f) => ({ ...f, patch: "+".repeat(20_000) }))
    merges({
      ...ready({ changed_files: 101 }),
      [filesRead(1)]: [{ body: big }],
      [filesRead(2)]: [{ body: [file("content/last.md")] }],
    })
  })

  test("5. 받은 파일 수가 changed_files와 다르면 머지하지 않는다", () => {
    refuses(ready({ changed_files: 2 }), /changed_files 2와 다르다/)
  })

  test("6. 라벨이 CI 실행보다 이르거나 같은 때면 머지하지 않는다", () => {
    for (const at of ["2026-12-10T05:59:59Z", "2026-12-10T06:00:00Z"])
      refuses({ ...ready(), [eventsRead]: [{ body: [labeled(at)] }] }, /다시 붙여야/)
  })

  test("6. 다른 라벨이 늦게 붙은 것은 세지 않는다", () => {
    const events = [labeled("2026-12-10T05:00:00Z"), labeled("2026-12-10T07:00:00Z", "other")]
    refuses({ ...ready(), [eventsRead]: [{ body: events }] }, /다시 붙여야/)
  })

  test("6. 가장 마지막에 붙은 때를 두 번째 페이지에서도 읽는다", () => {
    const old = Array.from({ length: 100 }, () => labeled("2026-12-10T05:00:00Z"))
    merges({
      ...ready(),
      [eventsRead]: [{ body: old }],
      [`GET ${api}/issues/7/events?per_page=100&page=2`]: [
        { body: [labeled("2026-12-10T06:30:00Z")] },
      ],
    })
  })
})

describe("읽기 실패", { concurrency: true }, () => {
  const reads = [pullList, pullRead, runsRead, checksRead, filesRead(1), eventsRead]
  for (const read of reads)
    test(`${read}을 읽지 못하면 머지하지 않고 실패한다`, () =>
      refuses(
        { ...dependabotReady(), [read]: [{ error: "gh: Server Error (HTTP 502)" }] },
        /HTTP 502/,
        1,
      ))
})

describe("머지와 그 뒤", { concurrency: true }, () => {
  test("머지 응답을 잃어도 이미 머지됐으면 CI를 부른다", () => {
    const result = run({
      ...ready(),
      [pullRead]: [{ body: pull() }, { body: pull() }, { body: merged }],
      [mergeCall]: [{ error: "unexpected EOF" }],
    })
    assert.strictEqual(result.status, 0, result.output)
    assert.deepStrictEqual(result.writes, [mergeCall, dispatchCall, deleteCall("content/news")])
  })

  test("일시 실패는 다시 한다", () => {
    const result = run({
      ...ready(),
      [mergeCall]: [{ error: "gh: Base branch was modified (HTTP 405)" }, { body: {} }],
    })
    assert.strictEqual(result.status, 0, result.output)
    assert.deepStrictEqual(result.writes, [
      mergeCall,
      mergeCall,
      dispatchCall,
      deleteCall("content/news"),
    ])
  })

  test("세 번 실패하면 CI를 부르지 않고 브랜치를 두고 실패한다", () => {
    const result = run({ ...ready(), [mergeCall]: [{ error: "gh: (HTTP 405)" }] })
    assert.strictEqual(result.status, 1, result.output)
    assert.deepStrictEqual(result.writes, [mergeCall, mergeCall, mergeCall])
  })

  test("실패한 사이에 조건이 어긋났으면 다시 하지 않고 0으로 끝낸다", () => {
    for (const changes of [head({ sha: mergeSha }), { labels: [] }]) {
      const result = run({
        ...ready(),
        [pullRead]: [{ body: pull() }, { body: pull() }, { body: pull(changes) }],
        [mergeCall]: [{ error: "gh: (HTTP 405)" }],
      })
      assert.strictEqual(result.status, 0, result.output)
      assert.deepStrictEqual(result.writes, [mergeCall])
    }
  })

  test("브랜치가 이미 지워졌어도 CI를 부르고 성공한다", () => {
    const result = run({
      ...ready(),
      [deleteCall("content/news")]: [{ error: "gh: Reference does not exist (HTTP 422)" }],
    })
    assert.strictEqual(result.status, 0, result.output)
    assert.deepStrictEqual(result.writes, [mergeCall, dispatchCall, deleteCall("content/news")])
  })

  test("CI 호출이 실패하면 브랜치를 지우지 않고 실패한다", () => {
    const result = run({ ...ready(), [dispatchCall]: [{ error: "gh: (HTTP 500)" }] })
    assert.strictEqual(result.status, 1, result.output)
    assert.deepStrictEqual(result.writes, [mergeCall, dispatchCall])
  })

  test("브랜치 이름의 셸 문자와 URL 문자는 그대로 인코딩해 넘긴다", () => {
    const encoded = "x/%24(id)%231"
    const result = run({
      ...ready(head({ ref: "x/$(id)#1" })),
      [deleteCall(encoded)]: [{}],
    })
    assert.strictEqual(result.status, 0, result.output)
    assert.strictEqual(result.writes.at(-1), deleteCall(encoded))
  })

  const rerun = (main: string, total: number): Record<string, Answer[]> => ({
    [pullList]: [{ body: [merged] }],
    [pullRead]: [{ body: merged }],
    [mainRead]: [{ body: { object: { sha: main } } }],
    [mainRunsRead]: [{ body: { total_count: total, workflow_runs: [] } }],
    [dispatchCall]: [{}],
  })

  test("머지된 PR로 다시 돌리면, 머지 커밋이 head인데 실행이 없을 때 CI를 부른다", () => {
    const result = run(rerun(mergeSha, 0))
    assert.strictEqual(result.status, 0, result.output)
    assert.deepStrictEqual(result.writes, [dispatchCall])
  })

  test("머지된 PR로 다시 돌려도 실행이 있으면 부르지 않는다", () => {
    const result = run(rerun(mergeSha, 1))
    assert.strictEqual(result.status, 0, result.output)
    assert.ok(result.calls.includes(mainRunsRead))
    assert.deepStrictEqual(result.writes, [])
  })

  test("main이 그 머지 커밋에서 옮겨 갔으면 부르지 않는다", () => {
    const result = run(rerun("c".repeat(40), 0))
    assert.strictEqual(result.status, 0, result.output)
    assert.deepStrictEqual(result.writes, [])
  })
})

describe("workflow", () => {
  const source = fs.readFileSync(
    path.join(here, "..", "..", ".github", "workflows", "auto-merge.yml"),
    "utf8",
  )
  const steps: { uses?: string; run?: string; with?: Record<string, unknown> }[] =
    YAML.parse(source).jobs["auto-merge"].steps

  test("이벤트 값을 셸에 넣지 않고, 기본 브랜치만 받는다", () => {
    for (const step of steps) assert.doesNotMatch(step.run ?? "", /\$\{\{/)
    const checkout = steps.filter((step) => step.uses?.startsWith("actions/checkout@"))
    assert.strictEqual(checkout.length, 1)
    assert.deepStrictEqual(checkout[0].with, {
      ref: "${{ github.event.repository.default_branch }}",
      "persist-credentials": false,
    })
  })
})
