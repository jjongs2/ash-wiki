// 소식 조사의 병합 스크립트(SKILL.md의 1. 주차, 2. 지난 호, 5. 중복, 7. 쓰기, 9. PR). 조사 에이전트가 낸 후보를 합치고, 같은 사건으로
// 보이는 후보와 지난 호 항목을 이유와 함께 알린다. 묶음은 제안이고, 무엇을 실을지는 5단계가 정한다. 후보와 검토
// 기록의 꼴은 researcher.md와 news-reviewer.md에 있다.
// 사용: npx tsx .claude/skills/wiki-news/merge.ts open
//       npx tsx .claude/skills/wiki-news/merge.ts past <작업 폴더> [--ref <브랜치>]...
//       npx tsx .claude/skills/wiki-news/merge.ts merge <작업 폴더> [--force]
//       npx tsx .claude/skills/wiki-news/merge.ts late <작업 폴더> <주차나 달>...
//       npx tsx .claude/skills/wiki-news/merge.ts exclude <작업 폴더> <주차나 달>...
//       npx tsx .claude/skills/wiki-news/merge.ts drop <작업 폴더> --reason <이유> <번호>...
//       npx tsx .claude/skills/wiki-news/merge.ts table <작업 폴더> <주차나 달>...
import fs from "node:fs"
import { spawnSync } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import {
  monthWeeks,
  parseWeeklyNews,
  weekDays,
  type NewsItem,
} from "../../../plugins/weekly-news/index"
import { repoRoot as root } from "../../../tools/repo"
import { LISTED, OUTLETS, outletNames, tableRows, visibleText } from "./check"
import type { CoverageRecord, Edition } from "./coverage"
import { git, readJsonl, weeksOf, writeJsonl } from "./work"

/** 조사 에이전트의 후보 한 줄(researcher.md의 출력). id는 병합이 붙인다. */
export interface Candidate {
  id?: string
  week: string
  title: string
  url: string
  outlet: string
  /** 그 소식을 찾은 매체. 판정표의 매체 열이고 빼는 기준의 셋째 조건이 센다. */
  found_outlet?: string
  date: string
  /** 다룬 발표의 날짜와 그 발표를 낸 곳. 늦게 찾은 놓침이 쓴다. */
  event_date?: string
  primary_outlet?: string
  verdict: "싣기" | "빼기"
  reason: string
  event?: { org: string; subject: string }
  same_event_seen_at?: string[]
  dup_of?: string
  digest?: string
  image?: string
  /** `1차` 또는 `제3자`(3. 찾기의 두 갈래). */
  kind?: string
  /** 판마다의 판별 질의와 발표 주체의 도메인. 독립 보도 수(6. 주요 소식)가 쓴다. */
  queries?: Partial<Record<Edition, string>>
  primary_domain?: string
  /** coverage.ts가 적는 판별 독립 보도 수. */
  coverage?: CoverageRecord
}

/** 지난 호의 소식 항목(past.tsv 한 줄). */
export interface PastItem {
  week: string
  title: string
  url: string
  outlet: string
  date: string
  summary: string
  /** 항목의 제목 id. 이전 호 링크의 앵커다(docs/weekly-news.md). */
  id?: string
}

/** 검토 에이전트의 기록 한 줄(news-reviewer.md의 출력). from은 원문을 바꿨을 때 바꾸기 전 주소다. */
export interface Review {
  url: string
  from?: string
  result: "통과" | "고침" | "뺌" | "소유자 확인 요청"
  reason: string
}

export type Published = Pick<NewsItem, "url" | "title" | "outlet" | "date">

export function normalizeUrl(url: string): string {
  try {
    const u = new URL(url.trim())
    const query = [...u.searchParams].filter(([key]) => !key.startsWith("utm_"))
    const search = query.length ? `?${new URLSearchParams(query)}` : ""
    const host = u.hostname.toLowerCase().replace(/^www\./, "")
    return `${host}${u.pathname.replace(/\/+$/, "")}${search}`
  } catch {
    return url.trim()
  }
}

const DAY = 24 * 60 * 60 * 1000

/** 날짜(`YYYY-MM-DD`)가 드는 ISO 주차(`2026-w36`). */
export function isoWeek(date: string): string {
  const day = new Date(`${date}T00:00:00Z`)
  const thursday = new Date(day.getTime() + (3 - ((day.getUTCDay() + 6) % 7)) * DAY)
  const year = thursday.getUTCFullYear()
  const week = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / (7 * DAY)) + 1
  return `${year}-w${String(week).padStart(2, "0")}`
}

const squash = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")

function bigrams(text: string): string[] {
  const s = text.toLowerCase().replace(/\s+/g, " ").trim()
  return Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2))
}

/** 두 제목의 바이그램 Dice 계수(0~1). */
export function similarity(a: string, b: string): number {
  const x = bigrams(a)
  const y = bigrams(b)
  if (!x.length || !y.length) return a.trim().toLowerCase() === b.trim().toLowerCase() ? 1 : 0
  const pool = new Map<string, number>()
  for (const g of y) pool.set(g, (pool.get(g) ?? 0) + 1)
  let shared = 0
  for (const g of x) {
    const n = pool.get(g) ?? 0
    if (n > 0) {
      shared++
      pool.set(g, n - 1)
    }
  }
  return (2 * shared) / (x.length + y.length)
}

// NHTSA 캠페인 번호(26V213 등). 다른 나라 신고가 이 번호를 적으면 같은 결함으로 본다.
const RECALL = /(?<![A-Za-z0-9])(\d{2}[VETC]\d{3})(?![A-Za-z0-9])/g
const SAME_TITLE = 0.8
const SAME_PAST_TITLE = 0.7
const SAME_URL_TITLE = 0.5
const MIN_SUBJECT = 4

function recalls(c: { title: string; url: string; subject?: string }): string[] {
  return [...`${c.title} ${c.url} ${c.subject ?? ""}`.matchAll(RECALL)].map((m) => m[1])
}

function sameKey(a: Candidate, b: Candidate): string | undefined {
  if (!a.event || !b.event) return undefined
  const [sa, sb] = [squash(a.event.subject), squash(b.event.subject)]
  const [oa, ob] = [squash(a.event.org), squash(b.event.org)]
  const short = sa.length <= sb.length ? sa : sb
  if (short.length < MIN_SUBJECT || !(sa.includes(sb) || sb.includes(sa)) || !oa || !ob)
    return undefined
  return oa.includes(ob) || ob.includes(oa) ? a.event.subject : undefined
}

/**
 * 싣기로 남은 후보 가운데 같은 사건으로 보이는 묶음. 같은 주소(제목도 비슷할 때), 한쪽이 본 주소
 * (same_event_seen_at), 같은 리콜 번호, 같은 사건 키(회사와 대상), 비슷한 제목이면 잇는다.
 */
export function sameEvents(candidates: Candidate[]): { ids: string[]; reasons: string[] }[] {
  const keep = candidates.filter((c) => c.verdict === "싣기")
  const parent = keep.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  const reasons = new Map<number, string[]>()
  const link = (i: number, j: number, reason: string) => {
    const [a, b] = [find(i), find(j)].sort((x, y) => x - y)
    const merged = [...(reasons.get(a) ?? []), ...(a === b ? [] : (reasons.get(b) ?? [])), reason]
    parent[b] = a
    reasons.delete(b)
    reasons.set(a, merged)
  }
  for (let i = 0; i < keep.length; i++) {
    for (let j = i + 1; j < keep.length; j++) {
      const [a, b] = [keep[i], keep[j]]
      const pair = `${a.id}, ${b.id}`
      const [ra, rb] = [a, b].map((c) => recalls({ ...c, subject: c.event?.subject }))
      const sameRecall = ra.find((n) => rb.includes(n))
      // 리콜 번호가 서로 다르면 제목이 비슷해도(같은 차종의 다른 리콜) 묶지 않는다.
      const otherRecalls = ra.length > 0 && rb.length > 0 && !sameRecall
      const key = sameKey(a, b)
      const seen = (x: Candidate, y: Candidate) =>
        (x.same_event_seen_at ?? []).some((u) => normalizeUrl(u) === normalizeUrl(y.url))
      if (
        normalizeUrl(a.url) === normalizeUrl(b.url) &&
        similarity(a.title, b.title) >= SAME_URL_TITLE
      )
        link(i, j, `같은 주소: ${pair}`)
      else if (seen(a, b)) link(i, j, `${a.id}이 본 주소: ${b.id}`)
      else if (seen(b, a)) link(i, j, `${b.id}이 본 주소: ${a.id}`)
      else if (sameRecall) link(i, j, `같은 리콜 번호 ${sameRecall}: ${pair}`)
      else if (key) link(i, j, `같은 사건 키 ${key}: ${pair}`)
      else if (!otherRecalls && similarity(a.title, b.title) >= SAME_TITLE)
        link(i, j, `비슷한 제목: ${pair}`)
    }
  }
  const groups = new Map<number, string[]>()
  keep.forEach((c, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), c.id ?? ""]))
  return [...groups]
    .filter(([, ids]) => ids.length > 1)
    .map(([rootIndex, ids]) => ({ ids, reasons: reasons.get(rootIndex) ?? [] }))
}

/** 후보와 같은 사건으로 보이는 지난 호 항목과 그 이유. */
export function pastMatches(
  c: Candidate,
  items: PastItem[],
): { item: PastItem; reasons: string[] }[] {
  const own = recalls({ ...c, subject: c.event?.subject })
  const subject =
    c.event && !recalls({ title: "", url: "", subject: c.event.subject }).length
      ? squash(c.event.subject)
      : ""
  const org = c.event ? squash(c.event.org) : ""
  return items
    .map((item) => {
      const reasons: string[] = []
      const text = squash(`${item.title} ${item.summary}`)
      const recall = recalls(item).find((n) => own.includes(n))
      if (normalizeUrl(item.url) === normalizeUrl(c.url)) reasons.push("같은 주소")
      if (recall) reasons.push(`같은 리콜 번호 ${recall}`)
      if (
        subject.length >= MIN_SUBJECT &&
        org &&
        text.includes(subject) &&
        `${text}${squash(item.outlet)}`.includes(org)
      )
        reasons.push(`같은 사건 키 ${c.event!.subject}`)
      if (similarity(item.title, c.title) >= SAME_PAST_TITLE) reasons.push("비슷한 제목")
      return { item, reasons }
    })
    .filter((m) => m.reasons.length)
}

const cell = (text: string) =>
  text
    .replace(/\s+/g, " ")
    .replace(/\|/g, "\\|")
    .replace(/(?<!\\)~/g, "\\~")
    .trim()

// 원문이 열리지 않아 뺀 후보의 이유 머리(SKILL.md 4. 고르기). 9단계가 PR 본문의 열지 못한 곳에 적는다.
const UNOPENED = "열리지 않음"
// 기간으로 뺀 후보의 이유 머리(SKILL.md 4. 고르기). 늦게 찾은 놓침이 센다.
const PERIOD = "기간"

/** 판정표의 판별 질의와 독립 보도 수 칸. 셈이 없으면 판별 질의만 적는다. */
function coverageCells(c: Candidate): [string, string] {
  const editions = [...new Set([...Object.keys(c.coverage ?? {}), ...Object.keys(c.queries ?? {})])]
  const record = c.coverage ?? {}
  const query = (e: string) => record[e as Edition]?.query ?? c.queries?.[e as Edition] ?? ""
  const count = (e: string) => {
    const r = record[e as Edition]
    if (!r) return ""
    return r.error ? `${e} 실패` : `${e} ${r.count}`
  }
  return [
    editions
      .map((e) => (query(e) ? `${e}: ${query(e)}` : ""))
      .filter(Boolean)
      .join("; "),
    editions.map(count).filter(Boolean).join(", "),
  ]
}

/**
 * 후보별 판정표(번호, 날짜, 매체, 제목, 판정, 이유, 판별 질의, 독립 보도 수). 싣기로 남은 후보만 호의 소식 항목에
 * 맞추고, 검토가 원문을 바꾼 후보는 바뀐 주소로 찾는다. 같은 주소의 항목과 후보가 여럿이면(목록 주소를 함께 쓰는
 * 리콜) 제목이 가까운 짝부터 하나씩 맞춰, 실림 수는 호의 소식 항목 수와 같다. 실리지 않은 후보의 이유는 검토 기록,
 * 그다음 후보의 이유에서 가져오고, 둘 다 없는 후보의 번호는 missing으로, 열리지 않음으로 뺀 후보는 unopened로
 * 낸다. 판별 질의와 독립 보도 수는 실린 후보에만 적고, 셈이 없는 실린 후보는 uncounted로, 셈이 실패한 판은
 * coverageFailed로 낸다.
 */
export function verdictTable(
  candidates: Candidate[],
  reviews: Review[],
  published: Published[],
): {
  markdown: string
  missing: string[]
  unopened: string[]
  uncounted: string[]
  coverageFailed: string[]
} {
  const reviewOf = candidates.map((c) =>
    reviews.find((r) => normalizeUrl(r.from || r.url) === normalizeUrl(c.url)),
  )
  const pairs: { c: number; p: number; score: number }[] = []
  candidates.forEach((c, ci) => {
    if (c.verdict !== "싣기") return
    const url = normalizeUrl(reviewOf[ci]?.url || c.url)
    published.forEach((p, pi) => {
      if (normalizeUrl(p.url) === url)
        pairs.push({ c: ci, p: pi, score: similarity(c.title, p.title) })
    })
  })
  const matched = new Map<number, number>()
  const used = new Set<number>()
  for (const { c, p } of pairs.sort((a, b) => b.score - a.score)) {
    if (matched.has(c) || used.has(p)) continue
    matched.set(c, p)
    used.add(p)
  }
  const missing: string[] = []
  const unopened: string[] = []
  const uncounted: string[] = []
  const coverageFailed: string[] = []
  const rows: { date: string; id: string; verdict: string; cells: string[] }[] = []
  candidates.forEach((c, ci) => {
    const review = reviewOf[ci]
    // 판정표의 매체 열은 찾은 매체다(빼는 기준의 셋째 조건이 이 열을 센다).
    let verdict = "뺌"
    let reason = ""
    if (matched.has(ci)) {
      verdict = "실림"
      reason = review?.from ? `검토: ${review.reason}` : ""
    } else if (review?.result === "뺌") reason = `검토: ${review.reason}`
    else if (c.verdict === "빼기" && c.reason.trim()) reason = c.reason
    else {
      missing.push(c.id ?? c.url)
      reason = "이유 없음"
    }
    if (verdict === "뺌" && reason.replace(/^검토: /, "").startsWith(UNOPENED))
      unopened.push(`${c.id ?? c.url} ${c.outlet} ${c.title}: ${reason}`)
    const coverage: [string, string] = verdict === "실림" ? coverageCells(c) : ["", ""]
    if (verdict === "실림") {
      const record = Object.entries(c.coverage ?? {})
      if (!record.length) uncounted.push(c.id ?? c.url)
      for (const [edition, r] of record)
        if (r?.error) coverageFailed.push(`${c.id ?? c.url} ${c.title} ${edition}: ${r.error}`)
    }
    rows.push({
      date: c.date,
      id: c.id ?? "-",
      verdict,
      cells: [c.date, foundOutlet(c), c.title, verdict, reason, ...coverage],
    })
  })
  for (const [pi, p] of published.entries()) {
    if (!used.has(pi))
      rows.push({
        date: p.date,
        id: "-",
        verdict: "실림",
        cells: [p.date, p.outlet, p.title, "실림", "후보 밖에서 더함", "", ""],
      })
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
  const kept = rows.filter((r) => r.verdict === "실림").length
  const markdown = [
    `<details><summary>후보 판정표 ${rows.length}건(실림 ${kept}, 뺌 ${rows.length - kept})</summary>`,
    "",
    "| 번호 | 날짜 | 매체 | 제목 | 판정 | 이유 | 판별 질의 | 독립 보도 수 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map((r) => `| ${[r.id, ...r.cells].map(cell).join(" | ")} |`),
    "",
    "</details>",
  ].join("\n")
  return { markdown, missing, unopened, uncounted, coverageFailed }
}

// 빼는 기준의 셋째 조건(outlets.md)으로 빼지 않는 줄의 표시.
const EXEMPT = ["드물게 냄", "배포처"]
// 셋째 조건이 보는 판정표의 주차 수(outlets.md 빼는 기준, 더하는 기준의 꾸준함과 같은 3개월).
export const RECENT_WEEKS = 13

/** last까지 n개 주차(오래된 것부터). */
export function recentWeeks(last: string, n: number): string[] {
  const monday = Date.parse(weekDays(last).start)
  return Array.from({ length: n }, (_, i) =>
    isoWeek(new Date(monday - (n - 1 - i) * 7 * DAY).toISOString().slice(0, 10)),
  )
}

/** 판정표 한 줄 가운데 셋째 조건이 쓰는 칸. 매체는 찾은 매체다. */
export interface VerdictRow {
  date: string
  outlet: string
}

const TABLE_HEAD = "<details><summary>후보 판정표"

/**
 * 판정표 코멘트(verdictTable의 markdown)의 행. 판정표 코멘트가 아니면 undefined. 판별 질의와 독립 보도 수는 이유 뒤의
 * 열이라, 그 열이 없는 옛 판정표도 같은 칸으로 읽는다.
 */
export function parseVerdictTable(body: string): VerdictRow[] | undefined {
  if (!body.trimStart().startsWith(TABLE_HEAD)) return undefined
  return body
    .split("\n")
    .filter(
      (line) =>
        line.startsWith("| ") && !line.startsWith("| 번호 |") && !line.startsWith("| --- |"),
    )
    .map((line) => {
      const cells = line
        .trim()
        .slice(1, -1)
        .split(/(?<!\\)\|/)
        .map((c) => c.trim().replace(/\\([|~])/g, "$1"))
      const [, date = "", outlet = ""] = cells
      return { date, outlet }
    })
}

/** 판정표 하나: 그 표가 다룬 호의 주차와 행. */
export interface FoundTable {
  weeks: string[]
  rows: VerdictRow[]
}

/** 후보를 찾은 매체. 예전 후보처럼 찾은 매체가 없으면 원문의 매체다. */
export const foundOutlet = (c: Candidate) => c.found_outlet?.trim() || c.outlet

/**
 * 셋째 조건: window(최근 13주) 판정표에 그 매체가 찾은 후보가 없고 비고에 EXEMPT 표시가 없는 매체 목록의 줄.
 * window의 주차를 판정표가 모두 덮지 못하면(13주치가 쌓이기 전) 조건을 걸지 않는다.
 */
export function exclusionCandidates(
  outletsMd: string,
  tables: FoundTable[],
  window: string[],
): { applied: boolean; covered: string[]; candidates: string[] } {
  const inside = tables.filter((t) => t.weeks.some((w) => window.includes(w)))
  const covered = window.filter((w) => inside.some((t) => t.weeks.includes(w)))
  // 창에 일부만 걸친 표(달 단위 소급)는 날짜가 창 안인 행만 센다.
  const counted = (t: FoundTable) =>
    t.weeks.every((w) => window.includes(w))
      ? t.rows
      : t.rows.filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date) && window.includes(isoWeek(r.date)))
  const found = new Set(inside.flatMap((t) => counted(t).map((r) => r.outlet)))
  const applied = covered.length === window.length
  const candidates = applied
    ? tableRows(outletsMd, LISTED)
        .filter(
          ([name, , , , note = ""]) => !found.has(name) && !EXEMPT.some((m) => note.includes(m)),
        )
        .map(([name]) => name)
    : []
  return { applied, covered, candidates }
}

/** 늦게 찾은 놓침 하나. 같은 사건의 후보는 한 놓침으로 묶는다. */
export interface LateMiss {
  ids: string[]
  title: string
  eventDate: string
  primary: string
}

/**
 * 늦게 찾은 놓침(SKILL.md 7. 쓰기): 기간으로 뺀 후보 가운데 다룬 발표(event_date, 없으면 발행일)가 first 주차
 * 전에 나왔고 지난 호에 없는 것. additions는 그 1차 발표처 가운데 매체 목록과 받지 않은 후보 표에 없는 곳이다.
 * 이번 실행이 찾은 것만 세므로 하한이다.
 */
export function lateMisses(
  candidates: Candidate[],
  past: PastItem[],
  first: string,
  outletsMd: string,
): { misses: LateMiss[]; additions: string[] } {
  const start = weekDays(first).start
  const late = candidates.filter((c) => {
    const day = (c.event_date || c.date || "").trim()
    return (
      c.verdict === "빼기" &&
      c.reason.trim().startsWith(PERIOD) &&
      /^\d{4}-\d{2}-\d{2}$/.test(day) &&
      day < start &&
      !pastMatches(c, past).length
    )
  })
  const groups = sameEvents(late.map((c) => ({ ...c, verdict: "싣기" as const })))
  const grouped = new Set(groups.flatMap((g) => g.ids))
  const misses = [
    ...groups.map((g) => late.filter((c) => g.ids.includes(c.id ?? ""))),
    ...late.filter((c) => !grouped.has(c.id ?? "")).map((c) => [c]),
  ]
    .map((cs) => ({
      ids: cs.map((c) => c.id ?? c.url),
      title: cs[0].title,
      eventDate: cs[0].event_date || cs[0].date,
      primary: cs.map((c) => c.primary_outlet?.trim()).find(Boolean) || cs[0].outlet,
    }))
    .sort(
      (a, b) =>
        candidates.findIndex((c) => (c.id ?? c.url) === a.ids[0]) -
        candidates.findIndex((c) => (c.id ?? c.url) === b.ids[0]),
    )
  const { listed, rejected } = outletNames(outletsMd)
  const additions = [...new Set(misses.map((m) => m.primary))].filter(
    (name) => !listed.has(name) && !rejected.has(name),
  )
  return { misses, additions }
}

const ISSUE = /^content\/news\/(\d{4}-w\d{2})\.md$/
// 소식 PR의 제목(SKILL.md 9. PR): `content: 2026년 41주차 주간 소식`, 소급 조사는 `content: 2026년 1월 주간 소식`.
const NEWS_TITLE = /^content: (\d{4})년 (?:(\d{1,2})주차|(\d{1,2})월) 주간 소식$/

/**
 * 소식 PR의 판정표가 다룬 호의 주차: 고친 호 가운데 제목의 주차나 달에 드는 것. 같은 PR이 고친 지난 호는
 * 들지 않는다.
 */
export function newsIssueWeeks(title: string, files: string[]): string[] {
  const m = title.match(NEWS_TITLE)
  if (!m) return []
  const [, year, week, month] = m
  const named = week
    ? [`${year}-w${week.padStart(2, "0")}`]
    : monthWeeks(`${year}-${month.padStart(2, "0")}`)
  return files.flatMap((f) => f.match(ISSUE)?.[1] ?? []).filter((w) => named.includes(w))
}

/** 열린 PR 하나와 그 PR이 고친 파일. */
export interface Pull {
  number: number
  branch: string
  files: string[]
}

/** 열린 PR 가운데 content/news의 호를 고치는 것과 그 호의 주차. */
export function newsPulls(pulls: Pull[]): { number: number; branch: string; weeks: string[] }[] {
  return pulls
    .map(({ number, branch, files }) => ({
      number,
      branch,
      weeks: files.flatMap((f) => f.match(ISSUE)?.[1] ?? []).sort(),
    }))
    .filter((p) => p.weeks.length)
}

function gh(args: string[]): string {
  const result = spawnSync("gh", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  if (result.status !== 0) throw new Error(`gh ${args.join(" ")}: ${result.stderr.trim()}`)
  return result.stdout
}

const lines = (text: string) => text.split("\n").filter(Boolean)

// 열린 PR과 그 PR이 고친 파일. 루틴 환경은 GraphQL이 막혀 gh pr list가 실패하므로 REST로 묻는다.
function openPulls(): number {
  const pulls: Pull[] = lines(
    gh([
      "api",
      "--paginate",
      "repos/{owner}/{repo}/pulls?state=open&per_page=100",
      "--jq",
      ".[] | [.number, .head.ref] | @tsv",
    ]),
  ).map((line) => {
    const [number, branch] = line.split("\t")
    const files = lines(
      gh([
        "api",
        "--paginate",
        `repos/{owner}/{repo}/pulls/${number}/files?per_page=100`,
        "--jq",
        ".[].filename",
      ]),
    )
    return { number: Number(number), branch, files }
  })
  const news = newsPulls(pulls)
  console.log(`열린 PR ${pulls.length}개, 그 가운데 호를 고치는 PR ${news.length}개`)
  for (const p of news) console.log(`#${p.number}\t${p.branch}\t${p.weeks.join(" ")}`)
  return 0
}

/** ref들의 호. 같은 주차가 여러 ref에 있으면 앞 ref의 것을 쓴다. */
function issuesAt(refs: string[]): Map<string, { ref: string; items: NewsItem[] }> {
  const issues = new Map<string, { ref: string; items: NewsItem[] }>()
  for (const ref of refs) {
    for (const file of git(["ls-tree", "--name-only", ref, "content/news/"]).split("\n")) {
      const week = file.match(ISSUE)?.[1]
      if (!week || issues.has(week)) continue
      const { items, errors } = parseWeeklyNews(week, git(["show", `${ref}:${file}`]))
      if (errors.length) throw new Error(`${ref}:${file}: ${errors[0].line}: ${errors[0].message}`)
      issues.set(week, { ref, items })
    }
  }
  return issues
}

const tsv = (text: string) => text.replace(/[\t\n\r]+/g, " ").trim()

function past(folder: string, refs: string[]): number {
  const main = "origin/main"
  const issues = issuesAt([main, ...refs])
  const lines = [...issues]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([week, { items }]) =>
      items.map((it) =>
        [week, it.title, it.url, it.outlet, it.date, visibleText(it.summary.markdown), it.id]
          .map(tsv)
          .join("\t"),
      ),
    )
  fs.writeFileSync(path.join(folder, "past.tsv"), lines.join("\n") + "\n")
  const fromOpen = [...issues].filter(([, i]) => i.ref !== main).map(([w, i]) => `${w}(${i.ref})`)
  console.log(`past.tsv: 호 ${issues.size}개, 항목 ${lines.length}건`)
  console.log(`열린 PR의 호: ${fromOpen.length ? fromOpen.join(", ") : "없음"}`)

  return 0
}

function readPast(folder: string): PastItem[] {
  const pastFile = path.join(folder, "past.tsv")
  return fs.existsSync(pastFile)
    ? fs
        .readFileSync(pastFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [week, title, url, outlet, date, summary = "", id] = line.split("\t")
          return { week, title, url, outlet, date, summary, id }
        })
    : []
}

function merge(folder: string, force: boolean): number {
  const target = path.join(folder, "merged.jsonl")
  if (fs.existsSync(target) && !force) {
    console.error(`${target}가 이미 있다. 다시 합치려면 --force(5단계에서 고친 판정이 지워진다)`)
    return 1
  }
  const dir = path.join(folder, "out")
  const rows: Candidate[] = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl") && !f.endsWith("-access.jsonl"))
    .sort()
    .flatMap((f) =>
      readJsonl<Candidate>(path.join(dir, f)).map((c, i) => ({
        ...c,
        id: `${f.slice(0, -".jsonl".length)}${String(i + 1).padStart(2, "0")}`,
      })),
    )
  writeJsonl(target, rows)
  const keep = rows.filter((c) => c.verdict === "싣기")
  const weeks = [...new Set(rows.map((c) => c.week))].sort()
  console.log(`후보 ${rows.length}건 → ${target}`)
  for (const w of weeks)
    console.log(
      `- ${w}: 싣기 ${keep.filter((c) => c.week === w).length}, 빼기 ${rows.filter((c) => c.week === w && c.verdict === "빼기").length}`,
    )

  const problems = keep.flatMap((c) => [
    ...(isoWeek(c.date) !== c.week
      ? [`${c.id}: 발행일 ${c.date}는 ${isoWeek(c.date)}인데 주차가 ${c.week}다`]
      : []),
    ...(!c.digest?.trim() ? [`${c.id}: 요약이 없다`] : []),
    ...(c.image?.includes(" ") ? [`${c.id}: 이미지 주소에 공백이 있다(%20)`] : []),
  ])
  console.log(`\n고칠 것 ${problems.length}건`)
  for (const p of problems) console.log(`- ${p}`)

  const label = (id: string) => {
    const c = rows.find((r) => r.id === id)!
    return `${id} ${c.week} ${c.outlet} | ${c.title.slice(0, 70)}`
  }
  const groups = sameEvents(rows)
  console.log(`\n같은 사건 묶음 후보 ${groups.length}개(5단계가 하나만 남긴다)`)
  for (const g of groups) {
    console.log(`- ${g.reasons.join("; ")}`)
    for (const id of g.ids) console.log(`  - ${label(id)}`)
  }

  const items = readPast(folder)
  if (!items.length) console.log("\npast.tsv가 없거나 비었다(2단계)")
  const hits = keep.flatMap((c) => {
    const found = pastMatches(c, items).map(
      (m) => `${m.item.week} "${m.item.title.slice(0, 60)}" (${m.reasons.join(", ")})`,
    )
    if (c.dup_of?.trim()) found.push(`조사 에이전트: ${c.dup_of}`)
    return found.length ? [{ id: c.id!, found }] : []
  })
  console.log(`\n지난 호와 같은 사건 후보 ${hits.length}건(새 진전이 없으면 5단계가 뺀다)`)
  for (const h of hits) {
    console.log(`- ${label(h.id)}`)
    for (const f of h.found) console.log(`  - ${f}`)
  }
  return 0
}

function drop(folder: string, ids: string[], reason: string): number {
  const target = path.join(folder, "merged.jsonl")
  const rows = readJsonl<Candidate>(target)
  const unknown = ids.filter((id) => !rows.some((r) => r.id === id))
  if (unknown.length) {
    console.error(`없는 번호: ${unknown.join(", ")}`)
    return 1
  }
  writeJsonl(
    target,
    rows.map((r) => (ids.includes(r.id!) ? { ...r, verdict: "빼기", reason } : r)),
  )
  console.log(`${ids.length}건을 빼기로: ${reason}`)
  return 0
}

function lateCommand(folder: string, weeks: string[]): number {
  const candidates = readJsonl<Candidate>(path.join(folder, "merged.jsonl"))
  const outletsMd = fs.readFileSync(path.join(root, OUTLETS), "utf8")
  const { misses, additions } = lateMisses(
    candidates,
    readPast(folder),
    [...weeks].sort()[0],
    outletsMd,
  )
  console.log(`늦게 찾은 놓침 ${misses.length}건(하한: 이번 실행이 찾은 것만 센다)`)
  for (const m of misses)
    console.log(`- ${m.ids.join(", ")} ${m.eventDate} ${m.primary} | ${m.title.slice(0, 70)}`)
  console.log(
    `\n목록 추가 후보로 확인할 1차 발표처 ${additions.length}곳(두 번 이상 실린 조건 없이)${additions.length ? `: ${additions.join(", ")}` : ""}`,
  )
  return 0
}

/** 머지된 소식 PR의 판정표. REST로 읽는다(루틴 환경은 GraphQL이 막혀 있다). since 뒤에 머지된 PR만 본다. */
function mergedTables(since: string): FoundTable[] {
  const pulls = lines(
    gh([
      "api",
      "--paginate",
      "repos/{owner}/{repo}/pulls?state=closed&per_page=100",
      "--jq",
      `.[] | select(.merged_at != null and .merged_at >= "${since}") | [.number, .title] | @tsv`,
    ]),
  )
  return pulls.flatMap((line) => {
    const [number, title] = line.split("\t")
    if (!NEWS_TITLE.test(title)) return []
    const files = lines(
      gh([
        "api",
        "--paginate",
        `repos/{owner}/{repo}/pulls/${number}/files?per_page=100`,
        "--jq",
        ".[].filename",
      ]),
    )
    const weeks = newsIssueWeeks(title, files)
    const comments = JSON.parse(
      gh([
        "api",
        "--paginate",
        "--slurp",
        `repos/{owner}/{repo}/issues/${number}/comments?per_page=100`,
      ]),
    ) as { body: string }[][]
    const rows = comments.flat().flatMap((c) => parseVerdictTable(c.body) ?? [])
    return weeks.length && rows.length ? [{ weeks, rows }] : []
  })
}

function exclude(folder: string, weeks: string[]): number {
  const last = [...weeks].sort().at(-1)!
  const window = recentWeeks(last, RECENT_WEEKS)
  const current: FoundTable = {
    weeks,
    rows: readJsonl<Candidate>(path.join(folder, "merged.jsonl")).map((c) => ({
      date: c.date,
      outlet: foundOutlet(c),
    })),
  }
  const outletsMd = fs.readFileSync(path.join(root, OUTLETS), "utf8")
  const tables = [...mergedTables(weekDays(window[0]).start), current]
  const { applied, covered, candidates } = exclusionCandidates(outletsMd, tables, window)
  console.log(
    `빼는 기준의 셋째 조건: ${window[0]}부터 ${last}까지 ${RECENT_WEEKS}주 가운데 판정표가 있는 주 ${covered.length}개(이번 실행 포함)`,
  )
  if (!applied) {
    console.log(`판정표가 ${RECENT_WEEKS}주를 다 덮지 못해 조건을 걸지 않는다`)
    return 0
  }
  console.log(
    `지울 줄 ${candidates.length}곳${candidates.length ? `: ${candidates.join(", ")}` : ""}`,
  )
  return 0
}

function table(folder: string, weeks: string[]): number {
  const candidates = readJsonl<Candidate>(path.join(folder, "merged.jsonl"))
  const reviewDir = path.join(folder, "review")
  const reviews = fs.existsSync(reviewDir)
    ? fs
        .readdirSync(reviewDir)
        .filter((f) => f.endsWith(".jsonl"))
        .flatMap((f) => readJsonl<Review>(path.join(reviewDir, f)))
    : []
  const published = weeks.flatMap((week) => {
    const file = path.join(root, "content", "news", `${week}.md`)
    return fs.existsSync(file) ? parseWeeklyNews(week, fs.readFileSync(file, "utf8")).items : []
  })
  const { markdown, missing, unopened, uncounted, coverageFailed } = verdictTable(
    candidates,
    reviews,
    published,
  )
  console.log(markdown)
  console.error(`\n${UNOPENED}으로 뺀 후보 ${unopened.length}건(PR 본문의 열지 못한 곳에 적는다)`)
  for (const line of unopened) console.error(`- ${line}`)
  console.error(
    `\n독립 보도 수를 세지 못한 판 ${coverageFailed.length}건(PR 본문의 열지 못한 곳에 적는다)`,
  )
  for (const line of coverageFailed) console.error(`- ${line}`)
  if (missing.length)
    console.error(
      `\n실리지 않았는데 이유가 없는 후보 ${missing.length}건: ${missing.join(", ")}(drop으로 이유를 적는다)`,
    )
  if (uncounted.length)
    console.error(
      `\n독립 보도 수가 없는 실린 후보 ${uncounted.length}건: ${uncounted.join(", ")}(coverage.ts로 센다)`,
    )
  return missing.length || uncounted.length ? 1 : 0
}

function main(): number {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      ref: { type: "string", multiple: true, default: [] },
      force: { type: "boolean", default: false },
      reason: { type: "string" },
    },
  })
  const [command, folder, ...rest] = positionals
  if (command === "open") return openPulls()
  const dir = folder && path.resolve(folder)
  if (dir && command === "past") return past(dir, values.ref!)
  if (dir && command === "late" && rest.length) return lateCommand(dir, weeksOf(rest))
  if (dir && command === "exclude" && rest.length) return exclude(dir, weeksOf(rest))
  if (dir && command === "merge") return merge(dir, values.force!)
  if (dir && command === "drop" && values.reason && rest.length)
    return drop(dir, rest, values.reason)
  if (dir && command === "table" && rest.length) return table(dir, weeksOf(rest))
  console.error("사용: merge.ts open | merge.ts past|merge|drop|table <작업 폴더> …(머리 주석)")
  return 2
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main()
}
