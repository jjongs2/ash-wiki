// 소식 조사의 독립 보도 수. 무엇을 세고 빼는지는 SKILL.md의 6. 주요 소식에 있고, 이 스크립트는 판별 질의를 Google
// News RSS로 돌려 그 규칙대로 센다. 작업 폴더를 주면 merged.jsonl의 실을 소식마다 두 판의 판별 질의(researcher.md의
// queries)를 돌려 그 줄의 coverage에 적고, 셈이 실패한 판은 error로 남긴다.
// 사용: npx tsx .claude/skills/wiki-news/coverage.ts <작업 폴더>
//       npx tsx .claude/skills/wiki-news/coverage.ts count --query <질의> --edition <en-US|ko> --week <주차>
//         --title <원문 제목> [--domain <발표 주체의 도메인>]...
import path from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { weekDays } from "../../../plugins/weekly-news/index"
import { similarity, type Candidate } from "./merge"
import { readJsonl, writeJsonl } from "./work"

/** Google News의 판과 그 판의 주소 인자. */
export const EDITIONS = {
  "en-US": "hl=en-US&gl=US&ceid=US:en",
  ko: "hl=ko&gl=KR&ceid=KR:ko",
} as const
export type Edition = keyof typeof EDITIONS
export const isEdition = (value: string): value is Edition => Object.hasOwn(EDITIONS, value)

/** 보도자료 배포처와 모음·주가 사이트. 매체 이름이나 도메인으로 맞춘다. */
export const EXCLUDED: { name: string; domain: string }[] = [
  { name: "PR Newswire", domain: "prnewswire.com" },
  { name: "Business Wire", domain: "businesswire.com" },
  { name: "GlobeNewswire", domain: "globenewswire.com" },
  { name: "PR TIMES", domain: "prtimes.jp" },
  { name: "EIN Presswire", domain: "einpresswire.com" },
  { name: "ACCESS Newswire", domain: "accessnewswire.com" },
  { name: "Accesswire", domain: "accesswire.com" },
  { name: "Newswire", domain: "newswire.com" },
  { name: "PRWeb", domain: "prweb.com" },
  { name: "뉴스와이어", domain: "newswire.co.kr" },
  { name: "Morningstar", domain: "morningstar.com" },
  { name: "Yahoo Finance", domain: "finance.yahoo.com" },
  { name: "Yahoo", domain: "yahoo.com" },
  { name: "MSN", domain: "msn.com" },
  { name: "MarketScreener", domain: "marketscreener.com" },
  { name: "Investing.com", domain: "investing.com" },
  { name: "Seeking Alpha", domain: "seekingalpha.com" },
  { name: "MarketBeat", domain: "marketbeat.com" },
  { name: "TradingView", domain: "tradingview.com" },
  { name: "Stock Titan", domain: "stocktitan.net" },
  { name: "Finanznachrichten", domain: "finanznachrichten.de" },
]

/** 원문 제목과 이 값 이상으로 비슷한 제목(바이그램 Dice)은 재게재로 보고 세지 않는다. */
export const REPRINT = 0.8

/** RSS 항목 하나. title은 Google News가 붙이는 ` - <매체>` 꼬리를 뗀 것이다. */
export interface RssItem {
  title: string
  outlet: string
  domain: string
  pubDate: string
}

const decode = (text: string) =>
  text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&")
    .trim()

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "")
  } catch {
    return ""
  }
}

/** 도메인이 그 도메인이거나 그 아래 호스트인가. */
const under = (host: string, domain: string) => {
  const d = domain
    .trim()
    .toLowerCase()
    .replace(/^www\./, "")
  return Boolean(d) && (host === d || host.endsWith(`.${d}`))
}

/** Google News RSS의 항목. */
export function parseRss(xml: string): RssItem[] {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, body]) => {
    const tag = (name: string) =>
      body.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1]
    const outlet = decode(tag("source") ?? "")
    const sourceUrl = body.match(/<source[^>]*\burl="([^"]*)"/)?.[1] ?? ""
    const raw = decode(tag("title") ?? "")
    const tail = ` - ${outlet}`
    return {
      title: outlet && raw.endsWith(tail) ? raw.slice(0, -tail.length) : raw,
      outlet,
      domain: hostOf(decode(sourceUrl)),
      pubDate: decode(tag("pubDate") ?? ""),
    }
  })
}

const DAY = 24 * 60 * 60 * 1000
const KST = 9 * 60 * 60 * 1000

/** 한국 시각 그 주(월요일 0시부터 다음 월요일 0시 전까지)의 UTC 밀리초 구간. */
export function kstWeek(week: string): { from: number; to: number } {
  const from = Date.parse(`${weekDays(week).start}T00:00:00Z`) - KST
  return { from, to: from + 7 * DAY }
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/**
 * 판별 질의의 RSS 주소. 한국 시각 월요일 0시는 Google News의 날짜 경계보다 앞서므로, 질의는 하루 앞(전 일요일)부터
 * 다음 월요일 전까지 묻고 pubDate로 그 주를 다시 거른다.
 */
export function coverageUrl(query: string, edition: Edition, week: string): string {
  const { start } = weekDays(week)
  const monday = Date.parse(`${start}T00:00:00Z`)
  const q = `${query} after:${day(monday - DAY)} before:${day(monday + 7 * DAY)}`
  return `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&${EDITIONS[edition]}`
}

export type ExcludedWhy = "기간" | "배포처·모음" | "발표 주체" | "재게재"

export interface Coverage {
  count: number
  /** 센 매체. */
  outlets: string[]
  excluded: { outlet: string; title: string; why: ExcludedWhy }[]
}

/** 항목에서 독립 보도 수를 센다. 같은 매체의 기사가 여럿이면 하나로 센다. */
export function independentCoverage(
  items: RssItem[],
  input: { week: string; title: string; domains: string[] },
): Coverage {
  const { from, to } = kstWeek(input.week)
  const excluded: Coverage["excluded"] = []
  const outlets = new Map<string, string>()
  for (const item of items) {
    const at = Date.parse(item.pubDate)
    const name = item.outlet.trim().toLowerCase()
    let why: ExcludedWhy | undefined
    if (!(at >= from && at < to)) why = "기간"
    else if (EXCLUDED.some((e) => e.name.toLowerCase() === name || under(item.domain, e.domain)))
      why = "배포처·모음"
    else if (input.domains.some((d) => under(item.domain, d))) why = "발표 주체"
    else if (input.title.trim() && similarity(item.title, input.title) >= REPRINT) why = "재게재"
    if (why) {
      excluded.push({ outlet: item.outlet, title: item.title, why })
      continue
    }
    const key = item.domain || name
    if (!outlets.has(key)) outlets.set(key, item.outlet)
  }
  return { count: outlets.size, outlets: [...outlets.values()], excluded }
}

export interface CoverageInput {
  query: string
  edition: Edition
  week: string
  /** 원문 제목. 이와 거의 같은 제목은 재게재다. */
  title: string
  /** 발표 주체의 도메인. 그 아래 호스트의 매체는 자사 매체다. */
  domains: string[]
}

export interface Fetching {
  fetch?: (url: string) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>
  sleep?: (ms: number) => Promise<void>
  /** HTTP 오류 뒤 다시 부르기 전에 쉬는 시간. 값은 researcher.md의 Google News 요령에서 왔다. */
  retryMs?: number
  /** 0건 뒤 다시 부르기 전에 쉬는 시간. 0건은 흔한 참값이라 짧게 둔다. */
  emptyMs?: number
}

const RETRIES = 2

/**
 * 판별 질의 하나의 독립 보도 수. HTTP 오류는 쉬었다 RETRIES번 다시 부르고, 그래도 안 되면 던진다. Google News가
 * 가끔 0건을 돌려주므로 0건도 한 번 다시 부른다.
 */
export async function countCoverage(input: CoverageInput, io: Fetching = {}): Promise<Coverage> {
  const get = io.fetch ?? ((url: string) => fetch(url))
  const sleep = io.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const retryMs = io.retryMs ?? 60_000
  const emptyMs = io.emptyMs ?? 5_000
  const url = coverageUrl(input.query, input.edition, input.week)
  const items = async (): Promise<RssItem[]> => {
    let lastError = ""
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      if (attempt > 0) await sleep(retryMs)
      try {
        const response = await get(url)
        if (response.ok) return parseRss(await response.text())
        lastError = `HTTP ${response.status}`
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
      }
    }
    throw new Error(`${url}: ${lastError}`)
  }
  let found = await items()
  if (found.length === 0) {
    await sleep(emptyMs)
    found = await items()
  }
  return independentCoverage(found, input)
}

/** merged.jsonl 한 줄에 적는 판별 셈. 셈이 실패하면 count 대신 error가 있다. */
export type CoverageRecord = Partial<
  Record<Edition, { query: string; count?: number; error?: string }>
>

/** 발표 주체의 도메인: primary_domain, 1차 발표를 실으면 그 원문의 호스트. */
export function domainsOf(c: Candidate): string[] {
  const own = c.kind === "1차" ? [hostOf(c.url)] : []
  return [...new Set([c.primary_domain?.trim() ?? "", ...own].filter(Boolean))]
}

// Google News 요청 사이의 간격(researcher.md의 Google News 요령).
const SPACING = 2_000

async function folderMain(folder: string): Promise<number> {
  const file = path.join(folder, "merged.jsonl")
  const rows = readJsonl<Candidate>(file)
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
  const missing: string[] = []
  const failed: string[] = []
  let first = true
  for (const c of rows) {
    if (c.verdict !== "싣기") continue
    const queries = Object.entries(c.queries ?? {}).filter(
      (e): e is [Edition, string] => isEdition(e[0]) && Boolean(e[1]?.trim()),
    )
    const absent = (Object.keys(EDITIONS) as Edition[]).filter(
      (e) => !queries.some(([q]) => q === e),
    )
    if (absent.length) missing.push(`${c.id} ${c.title}: ${absent.join(", ")}`)
    if (queries.length === 0) continue
    const record: CoverageRecord = {}
    for (const [edition, query] of queries) {
      if (!first) await sleep(SPACING)
      first = false
      try {
        const result = await countCoverage({
          query,
          edition,
          week: c.week,
          title: c.title,
          domains: domainsOf(c),
        })
        record[edition] = { query, count: result.count }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        record[edition] = { query, error: message }
        failed.push(`${c.id} ${c.title} ${edition}: ${message}`)
      }
    }
    c.coverage = record
    const shown = Object.entries(record)
      .map(([e, r]) => `${e} ${r?.error ? "실패" : r?.count}`)
      .join(", ")
    console.log(`- ${c.id} ${c.week} ${c.title.slice(0, 60)}: ${shown}`)
    writeJsonl(file, rows)
  }
  console.log(
    `\n셈이 실패한 판 ${failed.length}건(그 소식은 기준 4로 고르지 않고 열지 못한 곳에 적는다)`,
  )
  for (const line of failed) console.log(`- ${line}`)
  if (missing.length) {
    console.error(`\n판별 질의가 빠진 실을 소식 ${missing.length}건(queries를 적고 다시 센다)`)
    for (const line of missing) console.error(`- ${line}`)
    return 1
  }
  return 0
}

async function countMain(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      query: { type: "string" },
      edition: { type: "string" },
      week: { type: "string" },
      title: { type: "string", default: "" },
      domain: { type: "string", multiple: true, default: [] },
    },
  })
  if (!values.query || !values.week || !values.edition || !isEdition(values.edition)) return usage()
  const result = await countCoverage({
    query: values.query,
    edition: values.edition,
    week: values.week,
    title: values.title!,
    domains: values.domain!,
  })
  console.log(`독립 보도 수 ${result.count}`)
  for (const outlet of result.outlets) console.log(`- ${outlet}`)
  console.log(`\n세지 않은 항목 ${result.excluded.length}건`)
  for (const e of result.excluded) console.log(`- ${e.why}: ${e.outlet} | ${e.title}`)
  return 0
}

function usage(): number {
  console.error(
    "사용: coverage.ts <작업 폴더> | coverage.ts count --query … --edition en-US|ko --week … --title … [--domain …]",
  )
  return 2
}

async function main(): Promise<number> {
  const [first, ...rest] = process.argv.slice(2)
  if (first === "count") return countMain(rest)
  if (first && rest.length === 0) return folderMain(path.resolve(first))
  return usage()
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => (process.exitCode = code))
}
