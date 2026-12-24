import { execFileSync } from "node:child_process"
import { setTimeout as sleep } from "node:timers/promises"

// 자율 유지보수(.workforce/autopilot.md)와 Dependabot의 열린 PR을 훑어, 조건이 맞는 것 하나를 머지한다.
// .github/workflows/auto-merge.yml이 기본 브랜치의 이 파일을 `node`로 바로 돌린다. 의존성을 설치하지 않으므로
// Node 내장 모듈과 `gh`만 쓰고, 타입은 지우기만 하면 되는 문법으로 쓴다.
// 한 번에 하나만 머지하고 main의 CI와 배포가 성공해야 다음 것을 머지한다. 고장 나면 무엇 때문인지 알기 위해서다.
// GITHUB_TOKEN으로 부른 CI는 끝나도 이 workflow를 깨우지 않으므로, 머지한 실행이 끝까지 보고 새 실행을 부른다. 한 실행이
// 이어서 머지하지 않는 것은, 새 실행이라야 그사이 끈 AUTO_MERGE와 바뀐 조건을 다시 읽기 때문이다.
// 이벤트의 값은 쓰지 않는다. 늘 지금 상태를 다시 읽으므로 이벤트를 놓쳐도 다음 실행이 이어서 한다.
// 환경 변수: GITHUB_REPOSITORY, GH_TOKEN. AUTO_MERGE_RETRY_MS, AUTO_MERGE_WAIT_MS, AUTO_MERGE_LIMIT_MS는
// 테스트가 머지 재시도 간격, main을 다시 보는 간격, 기다리는 시간을 줄여 쓴다.
// 종료 코드: 머지할 것이 없으면 0, 읽기나 쓰기가 실패하면 1.

// 본문에서 한 줄을 다 쓸 때만 표식이다. 글 속에서 설명하는 것은 세지 않는다.
const marker = /^<!-- autopilot -->\s*$/m
// 스쿼시 커밋의 본문. `<!-- squash`와 `-->` 사이에 적는다(CONTRIBUTING.md의 스쿼시 커밋 절). 주지 않으면 GitHub가 PR
// 본문을 통째로 넣는다.
const squashBlock = /^<!-- squash\s*\n([\s\S]*?)^-->\s*$/m
const humanLabel = "ready-for-human"
const dependabot = "dependabot[bot]"
const ciPath = ".github/workflows/ci.yml"
// main이 고장 났을 때는 고치거나 되돌리는 이 브랜치만 머지한다.
const fixPrefix = "fix/autopilot-"
// 되돌린 의존성이 다시 머지되지 않게, 이 제목으로 시작하는 소유자의 이슈가 열려 있으면 Dependabot PR을 모두 둔다.
// 묶음 PR은 구성이 바뀌면 이름도 바뀌고, 같은 버전이 단독 PR과 묶음에 함께 들기도 해 PR 이름으로는 못 가린다.
const holdTitle = "chore: 되돌린 의존성"
const pagesTimeoutMs = 60 * 60 * 1000
const attempts = 3

interface PullRequest {
  number: number
  state: string
  draft: boolean
  merged: boolean
  mergeable: boolean | null
  body: string | null
  user: { login: string }
  labels: { name: string }[]
  head: { ref: string; sha: string; repo: { full_name: string } | null }
  base: { ref: string; sha: string }
}

interface Commit {
  author: { login: string } | null
  commit: { message: string }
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
  started_at: string | null
}

// ---- 판단. 바깥을 부르지 않는다. 머지하지 않을 이유를 돌려주고, 이유가 없으면 undefined다.

function pullRefusal(pull: PullRequest, repo: string): string | undefined {
  if (pull.state !== "open") return "열린 PR이 아니다"
  if (pull.head.repo?.full_name !== repo) return "이 저장소의 브랜치가 아니다"
  if (pull.base.ref !== "main") return "main으로 가는 PR이 아니다"
  if (pull.draft !== false) return "초안이다"
  if (pull.labels.some((label) => label.name === humanLabel)) return `\`${humanLabel}\` 라벨이 있다`
  if (pull.user.login === dependabot) return
  if (pull.user.login !== repo.split("/")[0])
    return "PR을 연 사람이 저장소 소유자도 Dependabot도 아니다"
  if (!marker.test(pull.body ?? "")) return "자율 유지보수의 표식이 없다"
}

// 사람이 머지할 때 쓰던 꼴이다. Dependabot PR은 Dependabot의 커밋 메시지를, 나머지는 `Closes` 줄과 squash 블록을
// 쓰고, 브랜치의 커밋이 적은 공동 작성자를 끝에 단다.
function squashMessage(pull: PullRequest, commits: Commit[]): string {
  const messages = commits.map(({ commit }) => commit.message.replaceAll("\r\n", "\n"))
  const text = (pull.body ?? "").replaceAll("\r\n", "\n")
  const bumped = commits.findIndex(({ author }) => author?.login === dependabot)
  const body =
    pull.user.login === dependabot
      ? (messages[bumped] ?? "").split("\n").slice(1).join("\n").trim()
      : [text.match(/^Closes #\d+.*$/gm)?.join("\n"), text.match(squashBlock)?.[1].trim()]
          .filter(Boolean)
          .join("\n\n")
  const authors = new Map<string, string>()
  for (const [, name, email] of messages.join("\n").matchAll(/^co-authored-by: *(.+?) *<(.+)>$/gim))
    if (!authors.has(email)) authors.set(email, `Co-authored-by: ${name} <${email}>`)
  const trailers = [...authors.values()].join("\n")
  return [body, body && trailers && "---------", trailers].filter(Boolean).join("\n\n")
}

function latestCiRun(runs: Run[], sha: string, events: string[]): Run | undefined {
  return runs
    .filter(
      (run) =>
        run.path === ciPath &&
        events.includes(run.event) &&
        run.head_sha === sha &&
        run.head_repository?.full_name === repo,
    )
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id)[0]
}

// Cloudflare는 같은 커밋에 끝나지 않은 검사를 남기고 끝난 것을 따로 만든다. 나중에 만든 것을 본다.
function latestPages(checks: CheckRun[]): CheckRun | undefined {
  return checks
    .filter((c) => c.name === "Cloudflare Pages" && c.app.slug === "cloudflare-workers-and-pages")
    .sort((a, b) => b.id - a.id)[0]
}

const succeeded = (result?: { status: string; conclusion: string | null }) =>
  result?.status === "completed" && result.conclusion === "success"

// ---- 바깥 호출. 모두 gh를 거친다.

function gh<T>(method: string, path: string, fields: Record<string, string> = {}): T {
  const args = ["api", "--method", method, path]
  for (const [key, value] of Object.entries(fields)) args.push("-f", `${key}=${value}`)
  // PR 목록에는 본문이 모두 실려 기본 버퍼(1MB)를 넘을 수 있다.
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
    const items = gh<T[]>(
      "GET",
      `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`,
    )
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
const retryMs = Number(process.env.AUTO_MERGE_RETRY_MS ?? 5_000)
const waitMs = Number(process.env.AUTO_MERGE_WAIT_MS ?? 30_000)
const limitMs = Number(process.env.AUTO_MERGE_LIMIT_MS ?? 60 * 60 * 1000)
const api = `repos/${repo}`

const readPull = (number: number) => gh<PullRequest>("GET", `${api}/pulls/${number}`)

const readRuns = (sha: string) =>
  gh<{ workflow_runs: Run[] }>(
    "GET",
    `${api}/actions/workflows/ci.yml/runs?head_sha=${sha}&per_page=100`,
  ).workflow_runs

const readPages = (sha: string) =>
  latestPages(
    gh<{ check_runs: CheckRun[] }>(
      "GET",
      `${api}/commits/${sha}/check-runs?check_name=Cloudflare%20Pages&filter=all&per_page=100`,
    ).check_runs,
  )

function callCi() {
  gh("POST", `${api}/actions/workflows/ci.yml/dispatches`, { ref: "main" })
  console.log("main에서 ci.yml을 불렀다")
}

const readMain = () =>
  gh<{ object: { sha: string } }>("GET", `${api}/git/ref/heads/main`).object.sha

// main의 head가 어떤 상태인지 본다. 앞의 머지가 아직 확인되지 않았으면 기다린다.
function mainState(main: string): "ok" | "broken" | "wait" | "unchecked" {
  const run = latestCiRun(readRuns(main), main, ["push", "workflow_dispatch"])
  if (!run) return "unchecked"
  const pages = readPages(main)
  if (run.status !== "completed") return "wait"
  // 끝나지 않는 배포를 끝없이 기다리지 않는다.
  const deploying = pages && pages.status !== "completed"
  if (deploying && Date.now() - Date.parse(pages.started_at ?? "") < pagesTimeoutMs) return "wait"
  return succeeded(run) && (!pages || succeeded(pages)) ? "ok" : "broken"
}

// 머지하지 않을 이유를 돌려준다. 없으면 undefined다.
function refusalOf(pull: PullRequest): string | undefined {
  const refusal = pullRefusal(pull, repo)
  if (refusal) return refusal
  if (pull.mergeable === false) return "main과 충돌한다"

  const sha = pull.head.sha
  if (!succeeded(latestCiRun(readRuns(sha), sha, ["pull_request"])))
    return "가장 최근 CI 실행이 성공하지 않았다"
  if (pull.head.ref.startsWith("dependabot/") && !succeeded(readPages(sha)))
    return "Cloudflare Pages 검사가 성공하지 않았다"

  // 되돌린 업데이트는 같은 브랜치 이름으로 다시 열린다. 그대로 두면 되돌릴 때마다 다시 머지된다.
  if (pull.user.login === dependabot) {
    const head = `${repo.split("/")[0]}:${pull.head.ref}`
    const before = pages<{ merged_at: string | null }>(`${api}/pulls?state=closed&head=${head}`)
    if (before.some((closed) => closed.merged_at)) return "전에 머지됐다가 되돌린 업데이트다"
  }
}

// 부를 때마다 직전에 PR을 다시 읽어 그대로인지 본다. 머지 호출이 실패해도 머지됐을 수 있다.
// sha를 넘기므로 다시 해도 다른 커밋은 머지되지 않는다.
async function merge(
  { number, head: { sha } }: PullRequest,
  main: string,
  commit_message: string,
): Promise<boolean> {
  for (let attempt = 1; ; attempt++) {
    const now = readPull(number)
    if (attempt > 1 && now.merged) return true
    let refusal = now.head.sha === sha ? pullRefusal(now, repo) : "새 커밋이 있다"
    // 훑는 사이 사람이 머지했으면 그 결과부터 확인해야 한다.
    if (!refusal && readMain() !== main) refusal = "그사이 main이 바뀌었다"
    if (refusal) {
      console.log(`#${number} 머지하지 않는다: ${refusal}`)
      return false
    }
    if (attempt > attempts) {
      process.exitCode = 1
      return false
    }
    try {
      gh("PUT", `${api}/pulls/${number}/merge`, {
        merge_method: "squash",
        sha,
        commit_message,
      })
      return true
    } catch (error) {
      console.log(`머지 호출이 실패했다 (${attempt}/${attempts}): ${(error as Error).message}`)
      if (attempt < attempts) await sleep(retryMs)
    }
  }
}

// 열린 PR을 훑어 하나를 머지한다. main의 CI를 불렀으면 true다.
async function sweep(): Promise<boolean> {
  const head = readMain()
  const state = mainState(head)
  if (state === "unchecked") {
    // GITHUB_TOKEN의 머지는 push 실행을 부르지 않는다. 머지한 실행이 부르지 못하고 끝났으면 여기서 부른다.
    callCi()
    return true
  }
  if (state === "wait") {
    console.log("main의 CI나 배포가 끝나기를 기다린다")
    return false
  }

  const owner = repo.split("/")[0]
  const issues = pages<{ title: string }>(`${api}/issues?state=open&creator=${owner}`)
  const held = issues.some((issue) => issue.title.startsWith(holdTitle))
  if (held) console.log(`\`${holdTitle}\` 이슈가 열려 있어 Dependabot PR은 머지하지 않는다`)
  if (state === "broken") console.log(`main이 고장 나 ${fixPrefix}* 브랜치만 머지한다`)

  const isFix = (pull: PullRequest) => pull.head.ref.startsWith(fixPrefix)
  const queue = pages<PullRequest>(`${api}/pulls?state=open&base=main`)
    .filter((pull) => state === "ok" || isFix(pull))
    .filter((pull) => !(held && pull.user.login === dependabot))
    .sort((a, b) => Number(isFix(b)) - Number(isFix(a)) || a.number - b.number)

  for (const { number } of queue) {
    let pull: PullRequest
    let message: string
    try {
      pull = readPull(number)
      const refusal = refusalOf(pull)
      if (refusal) {
        console.log(`#${number} 머지하지 않는다: ${refusal}`)
        continue
      }
      message = squashMessage(pull, pages<Commit>(`${api}/pulls/${number}/commits`))
    } catch (error) {
      // 하나를 읽지 못해도 나머지는 본다.
      console.log(`#${number} 읽지 못해 머지하지 않는다: ${(error as Error).message}`)
      process.exitCode = 1
      continue
    }
    if (!(await merge(pull, head, message))) continue
    console.log(`#${number} 머지했다`)
    callCi()
    const branch = pull.head.ref.split("/").map(encodeURIComponent).join("/")
    try {
      gh("DELETE", `${api}/git/refs/heads/${branch}`)
    } catch (error) {
      console.log(`브랜치를 지우지 못해 넘어간다: ${(error as Error).message}`)
    }
    return true
  }
  console.log("머지할 PR이 없다")
  return false
}

// 머지했으면 main이 확인되기를 기다려 다음 실행을 부른다. 끝나지 않으면 schedule이 줍는다.
if (await sweep()) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < limitMs) {
    await sleep(waitMs)
    const state = mainState(readMain())
    if (state === "wait" || state === "unchecked") continue
    console.log(`main의 상태: ${state}. 다음 실행을 부른다`)
    gh("POST", `${api}/actions/workflows/auto-merge.yml/dispatches`, { ref: "main" })
    break
  }
}
