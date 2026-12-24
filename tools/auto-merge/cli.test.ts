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
const mainSha = "b".repeat(40)
const baseSha = "d".repeat(40)

const mergeCall = `PUT ${api}/pulls/7/merge`
const dispatchCall = `POST ${api}/actions/workflows/ci.yml/dispatches`
const deleteCall = (branch: string) => `DELETE ${api}/git/refs/heads/${branch}`
const pullRead = `GET ${api}/pulls/7`
const pullList = `GET ${api}/pulls?state=open&base=main&per_page=100&page=1`
const runsRead = (ref: string) =>
  `GET ${api}/actions/workflows/ci.yml/runs?head_sha=${ref}&per_page=100`
const checksRead = (ref: string) =>
  `GET ${api}/commits/${ref}/check-runs?check_name=Cloudflare%20Pages&filter=all&per_page=100`
const filesRead = (page: number) => `GET ${api}/pulls/7/files?per_page=100&page=${page}`
const packageRead = (ref: string) => `GET ${api}/contents/package.json?ref=${ref}`
const closedRead = `GET ${api}/pulls?state=closed&head=jjongs2:dependabot/npm_and_yarn/ws-8.23.0&per_page=100&page=1`
const issuesRead = `GET ${api}/issues?state=open&creator=jjongs2&per_page=100&page=1`
const mainRead = `GET ${api}/git/ref/heads/main`

interface Answer {
  body?: unknown
  error?: string
}

const pull = (changes: object = {}) => ({
  number: 7,
  state: "open",
  draft: false,
  merged: false,
  mergeable: true,
  body: "본문\n\n<!-- autopilot -->",
  changed_files: 1,
  title: "content: $(id) `id` ${{ github.token }}",
  user: { login: "jjongs2" },
  labels: [],
  head: { ref: "content/news", sha, repo: { full_name: repo } },
  base: { ref: "main", sha: baseSha },
  ...changes,
})
const head = (changes: object) => ({
  head: { ref: "content/news", sha, repo: { full_name: repo }, ...changes },
})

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
const mainRun = (changes: object = {}) => ciRun({ event: "push", head_sha: mainSha, ...changes })
const runs = (...list: object[]) => [{ body: { total_count: list.length, workflow_runs: list } }]

const preview = (changes: object = {}) => ({
  id: 1,
  name: "Cloudflare Pages",
  app: { slug: "cloudflare-workers-and-pages" },
  status: "completed",
  conclusion: "success",
  started_at: new Date().toISOString(),
  ...changes,
})
const checks = (...list: object[]) => [{ body: { total_count: list.length, check_runs: list } }]

const file = (filename: string, previous_filename?: string) => ({
  filename,
  previous_filename,
  status: previous_filename ? "renamed" : "modified",
})
const many = (count: number) => Array.from({ length: count }, (_, i) => file(`content/${i}.md`))

// 조건이 모두 맞는 PR. 시험마다 어긋날 것만 덮어쓴다.
const ready = (changes: object = {}): Record<string, Answer[]> => ({
  [mainRead]: [{ body: { object: { sha: mainSha } } }],
  [runsRead(mainSha)]: runs(mainRun()),
  [checksRead(mainSha)]: checks(preview()),
  [issuesRead]: [{ body: [{ title: "다른 이슈" }] }],
  [pullList]: [{ body: [pull(changes)] }],
  [pullRead]: [{ body: pull(changes) }],
  [runsRead(sha)]: runs(ciRun()),
  [filesRead(1)]: [{ body: [file("content/a.md")] }],
  [mergeCall]: [{ body: { merged: true } }],
  [dispatchCall]: [{}],
  [deleteCall("content/news")]: [{}],
})

const dependabot = {
  user: { login: "dependabot[bot]" },
  body: "Bumps ws",
  ...head({ ref: "dependabot/npm_and_yarn/ws-8.23.0" }),
}
const dependabotReady = (): Record<string, Answer[]> => ({
  ...ready(dependabot),
  [checksRead(sha)]: checks(preview()),
  [closedRead]: [{ body: [{ merged_at: null }] }],
  [deleteCall("dependabot/npm_and_yarn/ws-8.23.0")]: [{}],
})

function run(routes: Record<string, Answer[]>, limitMs = 0) {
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
        AUTO_MERGE_RETRY_MS: "0",
        AUTO_MERGE_WAIT_MS: "0",
        AUTO_MERGE_LIMIT_MS: String(limitMs),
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

  test("되돌린 의존성 업데이트가 다시 열리면 머지하지 않는다", () => {
    const before = [{ body: [{ merged_at: null }, { merged_at: "2026-12-01T00:00:00Z" }] }]
    refuses({ ...dependabotReady(), [closedRead]: before }, /되돌린 업데이트/)
  })

  const pulls: [string, object, RegExp][] = [
    ["1. 다른 저장소의 브랜치", head({ repo: { full_name: "other/ash-wiki" } }), /저장소의 브랜치/],
    ["1. 지워진 fork", head({ repo: null }), /저장소의 브랜치/],
    ["1. main이 아닌 base", { base: { ref: "dev", sha: baseSha } }, /main으로/],
    ["1. 초안", { draft: true }, /초안/],
    ["2. ready-for-human", { labels: [{ name: "ready-for-human" }] }, /ready-for-human/],
    ["3. 표식 없음", { body: "본문" }, /표식/],
    ["3. 표식을 글 속에서 설명", { body: "본문 끝에 `<!-- autopilot -->`을 넣는다" }, /표식/],
    ["3. 본문 없음", { body: null }, /표식/],
    ["main과 충돌", { mergeable: false }, /충돌/],
    ["3. 다른 사람이 연 PR", { user: { login: "stranger" } }, /연 사람/],
  ]
  for (const [name, changes, reason] of pulls) test(name, () => refuses(ready(changes), reason))

  test("1. 읽는 사이에 닫혔으면 머지하지 않는다", () => {
    refuses({ ...ready(), [pullRead]: [{ body: pull({ state: "closed" }) }] }, /열린 PR이 아니다/)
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
    test(`4. CI: ${name}`, () => refuses({ ...ready(), [runsRead(sha)]: answer }, /CI 실행이 성공/))

  const previews: [string, Answer[]][] = [
    ["검사 없음", checks()],
    ["실패", checks(preview({ conclusion: "failure" }))],
    ["도는 중", checks(preview(), preview({ id: 2, status: "in_progress", conclusion: null }))],
    ["다른 app", checks(preview({ app: { slug: "github-actions" } }))],
  ]
  for (const [name, answer] of previews)
    test(`4. Dependabot 미리보기: ${name}`, () =>
      refuses({ ...dependabotReady(), [checksRead(sha)]: answer }, /Cloudflare Pages 검사/))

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
    test(`5. 막는 파일 ${name}은 사람에게 남긴다`, () =>
      refuses({ ...ready(), [filesRead(1)]: [{ body: [file(name)] }] }, /사람이 머지할 파일/))

  test("5. 옛 이름이 막는 파일이면 머지하지 않는다", () => {
    const renamed = file("docs/moved.md", "docs/agents/domain.md")
    refuses({ ...ready(), [filesRead(1)]: [{ body: [renamed] }] }, /사람이 머지할 파일/)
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
    [`GET ${api}/pulls?state=closed&head=jjongs2:content/news&per_page=100&page=1`]: [{ body: [] }],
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
    test(`5. ${author}의 PR에서 scripts를 바꾸면 사람에게 남긴다`, () =>
      refuses(
        changingPackage({ ...manifest, scripts: { check: "true" } }, author),
        /사람이 머지할 파일이 있다: "package.json"/,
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
    test(`5. package.json: ${name}은 막는다`, () =>
      refuses(changingPackage(after), /사람이 머지할 파일/))

  test("5. package.json의 이름을 바꾸거나 파일 종류를 바꾸면 막는다", () => {
    for (const entry of [
      file("old.json", "package.json"),
      { ...file("package.json"), status: "changed" },
    ])
      refuses({ ...ready(), [filesRead(1)]: [{ body: [entry] }] }, /사람이 머지할 파일/)
  })

  test("5. package.json 내용을 읽지 못하면 머지하지 않는다", () => {
    const routes = changingPackage(manifest)
    routes[packageRead(sha)] = [{ error: "gh: Not Found (HTTP 404)" }]
    refuses(routes, /HTTP 404/, 1)
  })

  test("머지 직전에 다시 읽어 조건이 어긋났으면 머지하지 않고 0으로 끝낸다", () => {
    for (const [changes, reason] of [
      [{ labels: [{ name: "ready-for-human" }] }, /ready-for-human/],
      [head({ sha: baseSha }), /새 커밋/],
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
      /사람이 머지할 파일이 있다: "CLAUDE.md"/,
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
})

describe("읽기 실패", { concurrency: true }, () => {
  const reads = [
    mainRead,
    runsRead(mainSha),
    checksRead(mainSha),
    issuesRead,
    pullList,
    pullRead,
    runsRead(sha),
    checksRead(sha),
    closedRead,
    filesRead(1),
  ]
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
      [pullRead]: [
        { body: pull() },
        { body: pull() },
        { body: pull({ state: "closed", merged: true }) },
      ],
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
    for (const changes of [head({ sha: baseSha }), { draft: true }]) {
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
})

describe("main의 상태", { concurrency: true }, () => {
  const fix = { number: 9, ...head({ ref: "fix/autopilot-revert" }) }
  const fixReady = (): Record<string, Answer[]> => ({
    ...ready(),
    [pullList]: [{ body: [pull(), pull(fix)] }],
    [`GET ${api}/pulls/9`]: [{ body: pull(fix) }],
    [`GET ${api}/pulls/9/files?per_page=100&page=1`]: [{ body: [file("content/a.md")] }],
    [`PUT ${api}/pulls/9/merge`]: [{}],
    [deleteCall("fix/autopilot-revert")]: [{}],
  })
  const mergedFix = [`PUT ${api}/pulls/9/merge`, dispatchCall, deleteCall("fix/autopilot-revert")]

  test("main에 CI 실행이 없으면 부르고 기다린다", () => {
    for (const answer of [runs(), runs(ciRun({ head_sha: mainSha }))]) {
      const result = run({ ...ready(), [runsRead(mainSha)]: answer })
      assert.strictEqual(result.status, 0, result.output)
      assert.deepStrictEqual(result.writes, [dispatchCall])
    }
  })

  test("main의 CI나 배포가 도는 중이면 기다린다", () => {
    const running = { status: "in_progress", conclusion: null }
    refuses({ ...ready(), [runsRead(mainSha)]: runs(mainRun(running)) }, /기다린다/)
    refuses(
      { ...ready(), [checksRead(mainSha)]: checks(preview(), preview({ id: 2, ...running })) },
      /기다린다/,
    )
  })

  const broken: [string, Record<string, Answer[]>][] = [
    ["CI 실패", { [runsRead(mainSha)]: runs(mainRun({ conclusion: "failure" })) }],
    ["배포 실패", { [checksRead(mainSha)]: checks(preview({ conclusion: "failure" })) }],
  ]
  for (const [name, change] of broken) {
    test(`${name}이면 다른 PR은 머지하지 않는다`, () =>
      refuses({ ...ready(), ...change }, /고장 나/))
    test(`${name}이어도 고치는 PR은 머지한다`, () => {
      const result = run({ ...fixReady(), ...change })
      assert.strictEqual(result.status, 0, result.output)
      assert.deepStrictEqual(result.writes, mergedFix)
    })
  }

  test("배포가 한 시간 넘게 끝나지 않으면 고장으로 본다", () => {
    const stuck = preview({
      status: "in_progress",
      conclusion: null,
      started_at: "2026-12-10T06:00:00Z",
    })
    refuses({ ...ready(), [checksRead(mainSha)]: checks(stuck) }, /고장 나/)
  })

  test("훑는 사이 main이 바뀌었으면 머지하지 않는다", () => {
    const moved = [{ body: { object: { sha: mainSha } } }, { body: { object: { sha: baseSha } } }]
    refuses({ ...ready(), [mainRead]: moved }, /main이 바뀌었다/)
  })

  test("되돌린 의존성 이슈가 열려 있으면 Dependabot PR만 둔다", () => {
    const held = { [issuesRead]: [{ body: [{ title: "chore: 되돌린 의존성(ws 8.23.0)" }] }] }
    refuses({ ...dependabotReady(), ...held }, /되돌린 의존성/)
    merges({ ...ready(), ...held })
  })

  test("앞의 PR을 읽지 못해도 다음 것을 머지하고, 실패로 끝낸다", () => {
    const result = run({
      ...fixReady(),
      [`GET ${api}/pulls/9`]: [{ error: "gh: Server Error (HTTP 502)" }],
    })
    assert.strictEqual(result.status, 1, result.output)
    assert.deepStrictEqual(result.writes, [mergeCall, dispatchCall, deleteCall("content/news")])
  })

  test("workflow_dispatch로 다시 돌린 CI가 성공했으면 정상이다", () => {
    const again = mainRun({
      id: 2,
      event: "workflow_dispatch",
      created_at: "2026-12-10T07:00:00Z",
    })
    merges({ ...ready(), [runsRead(mainSha)]: runs(mainRun({ conclusion: "failure" }), again) })
  })

  test("배포 검사가 아직 없으면 CI만 본다", () => {
    merges({ ...ready(), [checksRead(mainSha)]: checks() })
  })

  test("한 번에 하나만, 고치는 PR부터 머지한다", () => {
    const result = run(fixReady())
    assert.strictEqual(result.status, 0, result.output)
    assert.deepStrictEqual(result.writes, mergedFix)
  })

  const nextCall = `POST ${api}/actions/workflows/auto-merge.yml/dispatches`
  const afterMerge = (...answers: Answer[]): Record<string, Answer[]> => ({
    ...ready(),
    [mainRead]: [
      { body: { object: { sha: mainSha } } },
      { body: { object: { sha: mainSha } } },
      { body: { object: { sha: baseSha } } },
    ],
    [runsRead(baseSha)]: answers,
    [checksRead(baseSha)]: checks(preview()),
    [nextCall]: [{}],
  })
  const dispatched = (changes: object = {}) =>
    runs(mainRun({ event: "workflow_dispatch", head_sha: baseSha, ...changes }))
  const mergedOnce = [mergeCall, dispatchCall, deleteCall("content/news")]

  test("머지한 뒤 main이 확인되기를 기다려, CI를 다시 부르지 않고 다음 실행을 부른다", () => {
    for (const conclusion of ["success", "failure"]) {
      const running = dispatched({ status: "in_progress", conclusion: null })
      const routes = afterMerge(...runs(), ...running, ...dispatched({ conclusion }))
      const result = run(routes, 20_000)
      assert.strictEqual(result.status, 0, result.output)
      assert.deepStrictEqual(result.writes, [...mergedOnce, nextCall])
      assert.deepStrictEqual(result.args[result.calls.indexOf(nextCall)].slice(4), [
        "-f",
        "ref=main",
      ])
    }
  })

  test("기다리는 시간이 지나면 다음 실행을 부르지 않는다", () => {
    const result = run(afterMerge(...runs()))
    assert.strictEqual(result.status, 0, result.output)
    assert.deepStrictEqual(result.writes, mergedOnce)
  })

  test("머지할 것이 없으면 다음 실행을 부르지 않는다", () => {
    const result = run({ ...ready(), [pullList]: [{ body: [] }] }, 20_000)
    assert.deepStrictEqual(result.writes, [])
  })

  test("조건이 어긋난 PR은 건너뛰고 다음 것을 머지한다", () => {
    const next = { number: 8, ...head({ ref: "content/next", sha: baseSha }) }
    const result = run({
      ...ready({ mergeable: false }),
      [pullList]: [{ body: [pull(), pull(next)] }],
      [`GET ${api}/pulls/8`]: [{ body: pull(next) }],
      [runsRead(baseSha)]: runs(ciRun({ head_sha: baseSha })),
      [`GET ${api}/pulls/8/files?per_page=100&page=1`]: [{ body: [file("content/a.md")] }],
      [`PUT ${api}/pulls/8/merge`]: [{}],
      [deleteCall("content/next")]: [{}],
    })
    assert.strictEqual(result.status, 0, result.output)
    assert.strictEqual(result.writes[0], `PUT ${api}/pulls/8/merge`)
    assert.strictEqual(result.writes.length, 3)
  })
})

describe("workflow", () => {
  const source = fs.readFileSync(
    path.join(here, "..", "..", ".github", "workflows", "auto-merge.yml"),
    "utf8",
  )
  const job = YAML.parse(source).jobs["auto-merge"]
  const steps: { uses?: string; run?: string; with?: Record<string, unknown> }[] = job.steps

  test("저장소 변수를 켰을 때만 돌고, PR이 고르는 workflow로 돌지 않는다", () => {
    assert.match(job.if, /^vars\.AUTO_MERGE == 'true' && /)
    assert.deepStrictEqual(Object.keys(YAML.parse(source).on), [
      "workflow_run",
      "check_run",
      "schedule",
      "workflow_dispatch",
    ])
  })

  test("이벤트 값을 셸에 넣지 않고, 기본 브랜치만 받는다", () => {
    for (const step of steps) assert.doesNotMatch(step.run ?? "", /\$\{\{/)
    const checkout = steps.filter((step) => step.uses?.startsWith("actions/checkout@"))
    assert.strictEqual(checkout.length, 1)
    assert.deepStrictEqual(checkout[0].with, {
      ref: "main",
      "persist-credentials": false,
    })
  })
})
