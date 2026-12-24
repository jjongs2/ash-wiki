import { execFileSync } from "node:child_process"
import { setTimeout as sleep } from "node:timers/promises"
import { isDeepStrictEqual } from "node:util"

// `자동 병합` 라벨이 붙은 PR을 머지할지 정하고 머지한다. .github/workflows/auto-merge.yml이 기본 브랜치의
// 이 파일을 `node`로 바로 돌린다. 의존성을 설치하지 않으므로 Node 내장 모듈과 `gh`만 쓰고, 타입은 지우기만
// 하면 되는 문법으로 쓴다.
// 환경 변수: GITHUB_REPOSITORY, HEAD_SHA, GH_TOKEN. AUTO_MERGE_RETRY_MS는 테스트가 머지 재시도 간격을 줄여 쓴다.
// 종료 코드: 조건이 맞지 않아 머지하지 않으면 0, 막는 파일이 있거나 읽기나 쓰기가 실패하면 1.

const mergeLabel = "자동 병합"
const humanLabel = "ready-for-human"
const dependabot = "dependabot[bot]"
const ciPath = ".github/workflows/ci.yml"
const outlets = ".claude/skills/wiki-news/outlets.md"
const attempts = 3
const dependencyKeys = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
]
// git, file, npm alias, URL처럼 레지스트리의 버전이 아닌 것은 `:`나 `/`, 글자로 시작하는 꼴이라 걸린다.
const version = String.raw`(?:\^|~|>=)?\s*\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?`
const versionRange = new RegExp(`^${version}(?:(?:\\s*\\|\\|\\s*|\\s+-\\s+|\\s+)${version})*$`)

interface PullRequest {
  number: number
  state: string
  draft: boolean
  merged: boolean
  merge_commit_sha: string | null
  changed_files: number
  user: { login: string }
  labels: { name: string }[]
  head: { ref: string; sha: string; repo: { full_name: string } | null }
  base: { ref: string; sha: string }
}

interface Run {
  id: number
  path: string
  event: string
  head_sha: string
  head_repository: { full_name: string } | null
  status: string
  conclusion: string | null
  created_at: string
}

interface CheckRun {
  id: number
  name: string
  app: { slug: string }
  status: string
  conclusion: string | null
}

interface IssueEvent {
  event: string
  label?: { name: string }
  actor: { login: string } | null
  created_at: string
}

interface ChangedFile {
  filename: string
  previous_filename?: string
  status: string
}

// ---- 판단. 바깥을 부르지 않는다. 머지하지 않을 이유를 돌려주고, 이유가 없으면 undefined다.

const ownerOf = (repo: string) => repo.split("/")[0]

function pullRefusal(pull: PullRequest, repo: string, sha: string): string | undefined {
  const labels = pull.labels.map((label) => label.name)
  if (pull.state !== "open") return "열린 PR이 아니다"
  if (pull.head.repo?.full_name !== repo) return "이 저장소의 브랜치가 아니다"
  if (pull.base.ref !== "main") return "main으로 가는 PR이 아니다"
  if (pull.draft !== false) return "초안이다"
  if (pull.head.sha !== sha) return "head가 이벤트의 SHA가 아니다"
  if (!labels.includes(mergeLabel)) return `\`${mergeLabel}\` 라벨이 없다`
  if (labels.includes(humanLabel)) return `\`${humanLabel}\` 라벨이 있다`
  if (pull.user.login !== ownerOf(repo) && pull.user.login !== dependabot)
    return "PR을 연 사람이 저장소 소유자도 Dependabot도 아니다"
}

function latestCiRun(runs: Run[], repo: string, sha: string): Run | undefined {
  return runs
    .filter(
      (run) =>
        run.path === ciPath &&
        run.event === "pull_request" &&
        run.head_sha === sha &&
        run.head_repository?.full_name === repo,
    )
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id)[0]
}

function previewRefusal(checks: CheckRun[]): string | undefined {
  const latest = checks
    .filter((c) => c.name === "Cloudflare Pages" && c.app.slug === "cloudflare-workers-and-pages")
    .sort((a, b) => b.id - a.id)[0]
  if (latest?.status !== "completed" || latest.conclusion !== "success")
    return "Cloudflare Pages 검사가 성공하지 않았다"
}

function isBlocked(file: string): boolean {
  if (file === outlets) return false
  const segments = file.split("/")
  const name = segments.at(-1)!
  return (
    ["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", ".mcp.json"].includes(name) ||
    segments.includes(".claude") ||
    [".github/", ".workforce/", "docs/agents/", "tools/auto-merge/"].some((prefix) =>
      file.startsWith(prefix),
    ) ||
    /^tools\/check-[^/]*\//.test(file) ||
    file === "CONTRIBUTING.md" ||
    [
      "ticket-runner.json",
      ".node-version",
      ".npmrc",
      ".prettierignore",
      ".prettierrc",
      "tsconfig.json",
      "tools/repo.ts",
      "tools/edition-status/cli.ts",
      "tools/edition-status/coverage.ts",
    ].includes(file)
  )
}

// package.json은 의존성의 버전 값만 바뀐 것을 허용한다. 이름이 늘거나 줄거나, 다른 키가 바뀌면 안 된다.
function onlyVersionsChanged(before: unknown, after: unknown): boolean {
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value)
  if (!isObject(before) || !isObject(after)) return false
  const rest = (json: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(json).filter(([key]) => !dependencyKeys.includes(key)))
  if (!isDeepStrictEqual(rest(before), rest(after))) return false
  return dependencyKeys.every((key) => {
    const [a, b] = [before[key], after[key]]
    if (a === undefined && b === undefined) return true
    if (!isObject(a) || !isObject(b)) return false
    if (!isDeepStrictEqual(Object.keys(a).sort(), Object.keys(b).sort())) return false
    return Object.entries(b).every(
      ([name, value]) =>
        value === a[name] || (typeof value === "string" && versionRange.test(value)),
    )
  })
}

function labelRefusal(events: IssueEvent[], run: Run, owner: string): string | undefined {
  const last = events
    .filter((e) => e.event === "labeled" && e.label?.name === mergeLabel)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
    .at(-1)
  if (!last || !(Date.parse(last.created_at) > Date.parse(run.created_at)))
    return `\`${mergeLabel}\` 라벨이 CI 실행보다 늦게 붙지 않았다. 다시 붙여야 한다`
  if (last.actor?.login !== owner) return `\`${mergeLabel}\` 라벨을 저장소 소유자가 붙이지 않았다`
}

// ---- 바깥 호출. 모두 gh를 거친다.

function gh<T>(method: string, path: string, fields: Record<string, string> = {}): T {
  const args = ["api", "--method", method, path]
  for (const [key, value] of Object.entries(fields)) args.push("-f", `${key}=${value}`)
  // 바뀐 파일 응답에는 patch가 실려 기본 버퍼(1MB)를 넘는다.
  const output = execFileSync("gh", args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    timeout: 60_000,
    stdio: ["ignore", "pipe", "pipe"],
  })
  return (output.trim() === "" ? undefined : JSON.parse(output)) as T
}

function pages<T>(path: string): T[] {
  const all: T[] = []
  for (let page = 1; ; page++) {
    const items = gh<T[]>("GET", `${path}?per_page=100&page=${page}`)
    all.push(...items)
    if (items.length < 100) return all
  }
}

const env = (name: string) => {
  const value = process.env[name]
  if (!value) throw new Error(`${name}이 없다`)
  return value
}
const repo = env("GITHUB_REPOSITORY")
const sha = env("HEAD_SHA")
if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("HEAD_SHA가 커밋 SHA가 아니다")
const retryMs = Number(process.env.AUTO_MERGE_RETRY_MS ?? 5_000)
const api = `repos/${repo}`

const readPull = (number: number) => gh<PullRequest>("GET", `${api}/pulls/${number}`)

function readPackage(ref: string): unknown {
  const { content } = gh<{ content: string }>("GET", `${api}/contents/package.json?ref=${ref}`)
  return JSON.parse(Buffer.from(content, "base64").toString("utf8"))
}

function callCi() {
  gh("POST", `${api}/actions/workflows/ci.yml/dispatches`, { ref: "main" })
  console.log("main에서 ci.yml을 불렀다")
}

// 부를 때마다 직전에 PR을 다시 읽어 조건 1에서 3을 본다. 머지 호출이 실패해도 머지됐을 수 있다.
// sha를 넘기므로 다시 해도 다른 커밋은 머지되지 않는다.
async function merge(number: number): Promise<"merged" | "failed" | { refusal: string }> {
  for (let attempt = 1; ; attempt++) {
    const now = readPull(number)
    if (attempt > 1 && now.merged) return "merged"
    const refusal = pullRefusal(now, repo, sha)
    if (refusal) return { refusal }
    if (attempt > attempts) return "failed"
    try {
      gh("PUT", `${api}/pulls/${number}/merge`, { merge_method: "squash", sha })
      return "merged"
    } catch (error) {
      console.log(`머지 호출이 실패했다 (${attempt}/${attempts}): ${(error as Error).message}`)
      if (attempt < attempts) await sleep(retryMs)
    }
  }
}

// 조건을 모두 다시 읽어 확인하고 머지한다. 실패로 끝내야 하면 false를 돌려준다.
async function mergeIfReady(pull: PullRequest): Promise<boolean> {
  const skip = (reason: string) => {
    console.log(`#${pull.number} 머지하지 않는다: ${reason}`)
    return true
  }

  const refusal = pullRefusal(pull, repo, sha)
  if (refusal) return skip(refusal)

  const { workflow_runs } = gh<{ workflow_runs: Run[] }>(
    "GET",
    `${api}/actions/runs?head_sha=${sha}&event=pull_request&per_page=100`,
  )
  const run = latestCiRun(workflow_runs, repo, sha)
  if (run?.status !== "completed" || run.conclusion !== "success")
    return skip("가장 최근 CI 실행이 성공하지 않았다")

  if (pull.head.ref.startsWith("dependabot/")) {
    const { check_runs } = gh<{ check_runs: CheckRun[] }>(
      "GET",
      `${api}/commits/${sha}/check-runs?check_name=Cloudflare%20Pages&filter=all&per_page=100`,
    )
    const preview = previewRefusal(check_runs)
    if (preview) return skip(preview)
  }

  const files = pages<ChangedFile>(`${api}/pulls/${pull.number}/files`)
  const blocked = files
    .flatMap((file) => [file.filename, file.previous_filename])
    .filter((file) => file !== undefined && isBlocked(file))
  const manifest = files.filter((f) => [f.filename, f.previous_filename].includes("package.json"))
  if (
    manifest.length > 0 &&
    // 심볼릭 링크로 바꾸면 내용 응답이 대상 파일을 돌려줄 수 있어, 내용을 고친 것만 견준다.
    (manifest.some((file) => file.status !== "modified") ||
      !onlyVersionsChanged(readPackage(pull.base.sha), readPackage(sha)))
  )
    blocked.push("package.json")
  if (blocked.length > 0) {
    skip(`막는 파일이 있다: ${blocked.map((file) => JSON.stringify(file)).join(", ")}`)
    return false
  }
  if (files.length !== pull.changed_files)
    return skip(`받은 파일 ${files.length}개가 changed_files ${pull.changed_files}와 다르다`)

  const events = pages<IssueEvent>(`${api}/issues/${pull.number}/events`)
  const late = labelRefusal(events, run, ownerOf(repo))
  if (late) return skip(late)

  const result = await merge(pull.number)
  if (result === "failed") return false
  if (result !== "merged") return skip(result.refusal)
  console.log(`#${pull.number} 머지했다`)

  // GITHUB_TOKEN의 머지는 main의 push 실행을 부르지 않아 직접 부른다. 브랜치는 그 뒤에 지운다.
  callCi()
  const branch = pull.head.ref.split("/").map(encodeURIComponent).join("/")
  try {
    gh("DELETE", `${api}/git/refs/heads/${branch}`)
  } catch (error) {
    console.log(`브랜치를 지우지 못해 넘어간다: ${(error as Error).message}`)
  }
  return true
}

// 머지는 됐는데 CI를 부르지 못한 채 끝났으면, job을 다시 돌려 부른다.
function recover(pull: PullRequest) {
  if (!pull.merged || pull.head.sha !== sha || pull.base.ref !== "main") return
  const main = gh<{ object: { sha: string } }>("GET", `${api}/git/ref/heads/main`).object.sha
  if (pull.merge_commit_sha !== main) return
  const { total_count } = gh<{ total_count: number }>(
    "GET",
    `${api}/actions/workflows/ci.yml/runs?head_sha=${main}&per_page=1`,
  )
  if (total_count === 0) callCi()
}

const found = gh<{ number: number; head: { sha: string } }[]>(
  "GET",
  `${api}/commits/${sha}/pulls?per_page=100`,
).filter((pull) => pull.head.sha === sha)
if (found.length === 0) console.log("이 SHA가 head인 PR이 없다")

for (const { number } of found) {
  const pull = readPull(number)
  if (pull.state === "open") {
    if (!(await mergeIfReady(pull))) process.exitCode = 1
  } else {
    console.log(`#${number} 열린 PR이 아니다`)
    recover(pull)
  }
}
