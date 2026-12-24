import fs from "node:fs"

// cli.test.ts의 가짜 `gh`다. FAKE_GH_DIR의 routes.json에서 `<METHOD> <path>`의 답을 차례로 꺼내고(마지막
// 답은 되풀이한다), 받은 인자를 calls.jsonl에 한 줄씩 남긴다. 없는 경로는 실패해 시험이 실제 경로를 본다.
interface Answer {
  body?: unknown
  error?: string
}

const dir = process.env.FAKE_GH_DIR!
const args = process.argv.slice(2)
const log = `${dir}/calls.jsonl`
const before = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : []
fs.appendFileSync(log, JSON.stringify(args) + "\n")

const keyOf = (argv: string[]) => `${argv[2]} ${argv[3]}`
const key = keyOf(args)
const routes: Record<string, Answer[]> = JSON.parse(fs.readFileSync(`${dir}/routes.json`, "utf8"))
const answers = routes[key]
const seen = before.filter((line) => keyOf(JSON.parse(line)) === key).length
const answer = answers?.[Math.min(seen, answers.length - 1)] ?? {
  error: `gh: 모르는 경로 ${key}`,
}

if (answer.error !== undefined) {
  process.stderr.write(answer.error + "\n")
  process.exitCode = 1
} else if (answer.body !== undefined) process.stdout.write(JSON.stringify(answer.body))
